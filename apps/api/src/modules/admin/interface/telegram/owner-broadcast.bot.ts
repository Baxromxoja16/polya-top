import { Injectable } from '@nestjs/common';
import { zonedParts } from '@polya/shared-kernel';
import { type Composer, InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import {
  type BotFeature,
  FeatureOrder,
  TelegramFeature,
} from '../../../../platform/telegram/bot-feature.js';
import { isAdmin } from '../../../../platform/telegram/guards.js';
import { ADMIN_MENU, isMainMenuLabel } from '../../../../platform/telegram/main-menu.js';
import { TelegramMessenger } from '../../../../platform/telegram/telegram-messenger.js';
import {
  type AudienceCounts,
  type BroadcastError,
  broadcastTag,
  OwnerBroadcastService,
} from '../../application/owner-broadcast.service.js';
import {
  BROADCAST_CAPTION_MAX,
  BROADCAST_TEXT_MAX,
  type BroadcastAudience,
  isBroadcastAudience,
  type OwnerBroadcast,
  validateBroadcastContent,
} from '../../domain/owner-broadcast.js';

const STEP = 'admin.broadcast';
const DRAFT = 'adminBroadcast';
const ADMIN_TZ = 'Asia/Tashkent';
const pad = (n: number) => String(n).padStart(2, '0');

const AUDIENCE_LABEL: Record<BroadcastAudience, string> = {
  ALL: '👥 Hammasi (owner + yordamchi)',
  OWNERS: '👤 Faqat ownerlar',
  STAFF: '🧑‍💼 Faqat yordamchilar',
};

/** Admin ichki matnlari — faqat o'zbekcha (`adminText` kabi) */
export const broadcastText = {
  chooseAudience: (c: AudienceCounts) =>
    [
      '📣 Ownerlarga xabar',
      '',
      'Kimga yuboramiz?',
      `👥 Hammasi: ${c.ALL} · 👤 Ownerlar: ${c.OWNERS} · 🧑‍💼 Yordamchilar: ${c.STAFF}`,
      '',
      "ℹ️ Faol stadionlar (tasdiqlangan va ko'rikdagi) egalari va yordamchilari. " +
        "Botni bloklaganlar hisobga olinmaydi. Bu xizmat xabari — reklama limitlari qo'llanmaydi.",
    ].join('\n'),
  askContent: (audience: BroadcastAudience) =>
    [
      `${AUDIENCE_LABEL[audience]} — xabarni yuboring.`,
      '',
      `• Matn (${BROADCAST_TEXT_MAX} belgigacha) yoki`,
      `• Izohli rasm (izoh ${BROADCAST_CAPTION_MAX} belgigacha).`,
      '',
      "Xabar oluvchilarga aynan shu ko'rinishda boradi.",
    ].join('\n'),
  confirm: (audience: BroadcastAudience, n: number) =>
    `☝️ Xabar shu ko'rinishda boradi.\n${AUDIENCE_LABEL[audience]}: ${n} kishi.\n\nYuboraymi?`,
  btnSend: '✅ Yuborish',
  btnRewrite: '✏️ Qayta yozish',
  btnCancel: '❌ Bekor qilish',
  btnRefresh: '🔄 Natijani yangilash',
  cancelled: 'Xabar bekor qilindi.',
  alreadyHandled: 'Bu xabar allaqachon yuborilgan yoki bekor qilingan.',
  noRecipients: "Bu auditoriyada xabar oladigan hech kim yo'q.",
  empty: "Xabar bo'sh. Matn yoki izohli rasm yuboring.",
  tooLong: (photo: boolean) =>
    photo
      ? `Rasm izohi juda uzun (≤ ${BROADCAST_CAPTION_MAX} belgi). Qisqartirib, qayta yuboring.`
      : `Xabar juda uzun (≤ ${BROADCAST_TEXT_MAX} belgi). Qisqartirib, qayta yuboring.`,
  unsupported: 'Faqat matn yoki rasm yuboring.',
  started: (b: OwnerBroadcast) =>
    `📣 Xabar navbatga qo'yildi: ${b.stats.queued} / ${b.recipients}.\n` +
    "Yetkazish bir necha daqiqa davom etishi mumkin — natijani pastdagi tugma yoki /broadcasts bilan ko'ring.",
  notFound: 'Xabar topilmadi.',
  noHistory: 'Hali xabar yuborilmagan.',
};

const formatDate = (d: Date) => {
  const p = zonedParts(d, ADMIN_TZ);
  return `${pad(p.day)}.${pad(p.month)}.${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
};

const preview = (text: string, max = 60) => {
  const first = (text.split('\n')[0] ?? '').trim();
  const chars = [...first];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : first || '🖼 (rasm)';
};

export function broadcastStatsText(b: OwnerBroadcast): string {
  const s = b.stats;
  const pending = Math.max(0, s.queued - s.delivered - s.blocked - s.failed);
  return [
    `📣 ${formatDate(b.createdAt)} · ${AUDIENCE_LABEL[b.audience]}`,
    `«${preview(b.text)}»`,
    `Oluvchilar: ${b.recipients} · ✅ yetkazildi ${s.delivered} · 🔕 bloklagan ${s.blocked} · ` +
      `⚠️ xato ${s.failed}${pending ? ` · ⏳ navbatda ${pending}` : ''}`,
  ].join('\n');
}

interface Draft {
  audience: BroadcastAudience;
  text: string;
  photo: string | null;
}

const draftOf = (ctx: BotContext): Draft | null => {
  const d = ctx.session.drafts?.[DRAFT];
  if (!d || !isBroadcastAudience(d.audience)) return null;
  return {
    audience: d.audience,
    text: typeof d.text === 'string' ? d.text : '',
    photo: typeof d.photo === 'string' ? d.photo : null,
  };
};

const setDraft = (ctx: BotContext, draft: Partial<Draft> | undefined) => {
  const { [DRAFT]: _old, ...rest } = ctx.session.drafts ?? {};
  ctx.session.drafts = draft ? { ...rest, [DRAFT]: { ...draft } } : rest;
};

const statsKeyboard = (id: string) =>
  new InlineKeyboard().text(broadcastText.btnRefresh, `adm:ob:s:${id}`);

/**
 * TZ AD-6: "📣 Ownerlarga xabar" — auditoriya → xabar (matn yoki izohli rasm) → ko'rib chiqish → yuborish.
 * Yuborish `TelegramMessenger` navbati orqali (MK-6: ≤ 25 xabar/s); natijalar teg bo'yicha hisoblanadi.
 */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE)
export class OwnerBroadcastBotFeature implements BotFeature {
  constructor(
    private readonly broadcasts: OwnerBroadcastService,
    private readonly messenger: TelegramMessenger,
  ) {}

  register(bot: Composer<BotContext>): void {
    const admin = bot.filter(isAdmin);

    const start = async (ctx: BotContext) => {
      ctx.session.awaiting = undefined;
      setDraft(ctx, undefined);
      const counts = await this.broadcasts.counts();
      const kb = new InlineKeyboard();
      for (const a of ['ALL', 'OWNERS', 'STAFF'] as const)
        kb.text(`${AUDIENCE_LABEL[a]} (${counts[a]})`, `adm:ob:a:${a}`).row();
      kb.text(broadcastText.btnCancel, 'adm:ob:x');
      await ctx.reply(broadcastText.chooseAudience(counts), { reply_markup: kb });
    };
    admin.hears(ADMIN_MENU.broadcast, start);
    admin.command('broadcast', start);

    admin.callbackQuery(/^adm:ob:a:(ALL|OWNERS|STAFF)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      const audience = ctx.match[1] as BroadcastAudience;
      await this.askContent(ctx, audience);
    });

    admin.callbackQuery('adm:ob:re', async (ctx) => {
      await ctx.answerCallbackQuery();
      const draft = draftOf(ctx);
      if (!draft) return void (await ctx.reply(broadcastText.alreadyHandled));
      await this.askContent(ctx, draft.audience);
    });

    admin.callbackQuery('adm:ob:x', async (ctx) => {
      await ctx.answerCallbackQuery();
      ctx.session.awaiting = undefined;
      setDraft(ctx, undefined);
      await ctx
        .editMessageReplyMarkup({ reply_markup: new InlineKeyboard() })
        .catch(() => undefined);
      await ctx.reply(broadcastText.cancelled);
    });

    // Xabar mazmuni: matn yoki rasm
    admin.on('message', async (ctx, next) => {
      if (ctx.session.awaiting?.kind !== STEP) return next();
      const text = ctx.message.text ?? ctx.message.caption ?? '';
      // Buyruq yoki menyu tugmasi — oqimdan chiqish, odatdagidek ishlansin
      if (ctx.message.text && (text.startsWith('/') || isMainMenuLabel(text))) {
        ctx.session.awaiting = undefined;
        return next();
      }
      const draft = draftOf(ctx);
      if (!draft) {
        ctx.session.awaiting = undefined;
        return next();
      }
      const photo = ctx.message.photo?.at(-1)?.file_id ?? null;
      if (!ctx.message.text && !photo) return void (await ctx.reply(broadcastText.unsupported));
      const invalid = validateBroadcastContent(text.trim(), photo);
      if (invalid) return void (await ctx.reply(this.errorText(invalid, photo !== null)));

      ctx.session.awaiting = undefined;
      setDraft(ctx, { audience: draft.audience, text: text.trim(), photo });
      const n = (await this.broadcasts.recipients(draft.audience)).length;
      // Oldindan ko'rish: oluvchilar aynan shuni oladi
      if (photo) await ctx.replyWithPhoto(photo, text.trim() ? { caption: text.trim() } : {});
      else await ctx.reply(text.trim());
      await ctx.reply(broadcastText.confirm(draft.audience, n), {
        reply_markup: new InlineKeyboard()
          .text(broadcastText.btnSend, 'adm:ob:go')
          .row()
          .text(broadcastText.btnRewrite, 'adm:ob:re')
          .text(broadcastText.btnCancel, 'adm:ob:x'),
      });
    });

    admin.callbackQuery('adm:ob:go', async (ctx) => {
      await ctx.answerCallbackQuery();
      const draft = draftOf(ctx);
      // Ikki marta bosish: qoralama birinchi bosishda o'chiriladi
      setDraft(ctx, undefined);
      ctx.session.awaiting = undefined;
      await ctx
        .editMessageReplyMarkup({ reply_markup: new InlineKeyboard() })
        .catch(() => undefined);
      if (!draft || (!draft.text && !draft.photo))
        return void (await ctx.reply(broadcastText.alreadyHandled));
      const r = await this.broadcasts.prepare({ ...draft, adminTelegramId: ctx.from.id });
      if (!r.ok) return void (await ctx.reply(this.errorText(r.error, draft.photo !== null)));
      const { broadcast, recipients } = r.value;
      const options = {
        tag: broadcastTag(broadcast.id),
        ...(broadcast.photo ? { photo: broadcast.photo } : {}),
      };
      let queued = 0;
      for (const recipient of recipients)
        if (await this.messenger.send(recipient.telegramId, broadcast.text, undefined, options))
          queued++;
      await this.broadcasts.record(broadcast.id, 'queued', queued);
      const fresh = (await this.broadcasts.find(broadcast.id)) ?? broadcast;
      await ctx.reply(broadcastText.started(fresh), { reply_markup: statsKeyboard(broadcast.id) });
    });

    admin.callbackQuery(/^adm:ob:s:([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      const b = await this.broadcasts.find(ctx.match[1] as string);
      if (!b) return void (await ctx.reply(broadcastText.notFound));
      const text = broadcastStatsText(b);
      await ctx
        .editMessageText(text, { reply_markup: statsKeyboard(b.id) })
        .catch(async (e: unknown) => {
          // EC-T4: "o'zgarmadi" — e'tiborsiz; boshqa xato — yangi xabar
          if (String(e).includes('message is not modified')) return;
          await ctx.reply(text, { reply_markup: statsKeyboard(b.id) });
        });
    });

    admin.command('broadcasts', async (ctx) => {
      const list = await this.broadcasts.recent(5);
      if (list.length === 0) return void (await ctx.reply(broadcastText.noHistory));
      await ctx.reply(list.map(broadcastStatsText).join('\n\n'));
    });
  }

  private async askContent(ctx: BotContext, audience: BroadcastAudience): Promise<void> {
    if (!isBroadcastAudience(audience)) return;
    ctx.session.awaiting = { kind: STEP };
    setDraft(ctx, { audience, text: '', photo: null });
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => undefined);
    await ctx.reply(broadcastText.askContent(audience), {
      reply_markup: new InlineKeyboard().text(broadcastText.btnCancel, 'adm:ob:x'),
    });
  }

  private errorText(error: BroadcastError, photo: boolean): string {
    if (error === 'NO_RECIPIENTS') return broadcastText.noRecipients;
    if (error === 'TOO_LONG') return broadcastText.tooLong(photo);
    return broadcastText.empty;
  }
}
