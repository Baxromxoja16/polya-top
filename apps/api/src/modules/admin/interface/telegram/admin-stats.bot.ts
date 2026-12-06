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
import { ADMIN_MENU } from '../../../../platform/telegram/main-menu.js';
import type { BotBlockedPage } from '../../../identity/index.js';
import {
  BOT_BLOCKED_PAGE,
  type BookingFunnel,
  type PlatformStats,
  StatisticsService,
} from '../../application/statistics.service.js';

/** Admin ichki matnlari — sanalar Toshkent vaqtida */
const ADMIN_TZ = 'Asia/Tashkent';
const pad = (n: number) => String(n).padStart(2, '0');

const line = (title: string, f: BookingFunnel) =>
  `${title}: so'rov ${f.requests} · ✅ ${f.confirmed} · ❌ ${f.rejected} · ⌛ ${f.expired} · ` +
  `🚫 ${f.cancelled} · 👻 ${f.noShow} · konversiya ${f.conversion}%`;

export function statsText(s: PlatformStats): string {
  const v = s.venues;
  return [
    '📊 Polya.top statistikasi',
    '',
    `👥 Foydalanuvchilar: ${s.users.total} (7 kunda +${s.users.newSince})`,
    `   Owner: ${s.users.owners} · ⛔ bloklangan: ${s.users.blocked} · 🔕 botni bloklagan: ${s.users.botBlocked}`,
    `🏟 Stadionlar: ✅ ${v.APPROVED ?? 0} · ⏳ ${v.PENDING_REVIEW ?? 0} · ❌ ${v.REJECTED ?? 0} · 🗄 ${v.ARCHIVED ?? 0} · ⛔ ${v.BLOCKED ?? 0}`,
    '',
    line('📅 24 soat', s.today),
    line('🗓 7 kun', s.week),
    `🤝 E'lonlar (7 kun): ${s.lineups.lineups} · so'rov ${s.lineups.requests} · ✅ qabul ${s.lineups.accepted} · to'lgan ${s.lineups.filledPct}%`,
  ].join('\n');
}

const formatDate = (d: Date) => {
  const p = zonedParts(d, ADMIN_TZ);
  return `${pad(p.day)}.${pad(p.month)}.${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
};

/** TZ AD-4a: botni bloklaganlar sahifasi */
export function botBlockedText(page: BotBlockedPage, pageNo: number): string {
  if (page.total === 0) return "🔕 Botni bloklagan foydalanuvchilar yo'q.";
  const pages = Math.ceil(page.total / BOT_BLOCKED_PAGE);
  if (page.items.length === 0) return `🔕 Bu sahifa bo'sh (jami ${page.total}).`;
  const rows = page.items.map((u, i) => {
    const n = pageNo * BOT_BLOCKED_PAGE + i + 1;
    const owner = u.roles.includes('OWNER') ? ' · 🏟 Owner' : '';
    return [
      `${n}. ${u.name}${u.username ? ` (@${u.username})` : ''}${owner}`,
      `   📞 ${u.phone ?? "yo'q"} · ID ${u.telegramId}`,
      `   🕓 ${u.approximate ? '~' : ''}${formatDate(u.blockedAt)}`,
    ].join('\n');
  });
  return [
    `🔕 Botni bloklaganlar: ${page.total} (sahifa ${pageNo + 1}/${pages})`,
    '',
    ...rows,
    '',
    ...(page.items.some((u) => u.approximate)
      ? ['~ — taxminiy sana (bu funksiyadan oldin bloklaganlar)']
      : []),
    "ℹ️ Faqat xabar yuborishga urinilganda aniqlanadi — haqiqiy son ko'proq bo'lishi mumkin. " +
      "Foydalanuvchi botga qayta yozsa, ro'yxatdan o'zi chiqadi.",
  ].join('\n');
}

function botBlockedKeyboard(total: number, pageNo: number): InlineKeyboard | undefined {
  const kb = new InlineKeyboard();
  if (pageNo > 0) kb.text('⬅️ Oldingi', `adm:bb:${pageNo - 1}`);
  if ((pageNo + 1) * BOT_BLOCKED_PAGE < total) kb.text('Keyingi ➡️', `adm:bb:${pageNo + 1}`);
  return kb.inline_keyboard[0]?.length ? kb : undefined;
}

/** TZ AD-4: `/stats`; AD-4a: `/botblocked` va statistikadagi tugma */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE)
export class AdminStatsBotFeature implements BotFeature {
  constructor(private readonly stats: StatisticsService) {}

  register(bot: Composer<BotContext>): void {
    const admin = bot.filter(isAdmin);
    const show = async (ctx: BotContext) => {
      const s = await this.stats.snapshot();
      const kb =
        s.users.botBlocked > 0
          ? new InlineKeyboard().text(`🔕 Botni bloklaganlar (${s.users.botBlocked})`, 'adm:bb:0')
          : undefined;
      await ctx.reply(statsText(s), kb ? { reply_markup: kb } : {});
    };
    admin.command('stats', show);
    admin.hears(ADMIN_MENU.stats, show);

    admin.command('botblocked', async (ctx) => {
      const page = await this.stats.botBlocked(0);
      const kb = botBlockedKeyboard(page.total, 0);
      await ctx.reply(botBlockedText(page, 0), kb ? { reply_markup: kb } : {});
    });

    admin.callbackQuery(/^adm:bb:(\d{1,4})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      const pageNo = Number(ctx.match[1]);
      const page = await this.stats.botBlocked(pageNo);
      const text = botBlockedText(page, pageNo);
      const kb = botBlockedKeyboard(page.total, pageNo);
      // Statistika xabaridagi tugma — yangi xabar; sahifalash — shu xabarni tahrirlash
      const fromStats = ctx.callbackQuery.message?.text?.startsWith('📊') ?? false;
      if (fromStats) return void (await ctx.reply(text, kb ? { reply_markup: kb } : {}));
      await ctx.editMessageText(text, kb ? { reply_markup: kb } : {}).catch(async (e: unknown) => {
        // EC-T4: eski xabarni tahrirlab bo'lmasa — yangi xabar; "o'zgarmadi" xatosi e'tiborsiz
        if (String(e).includes('message is not modified')) return;
        await ctx.reply(text, kb ? { reply_markup: kb } : {});
      });
    });
  }
}
