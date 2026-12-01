import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '@polya/shared-kernel';
import { type Composer, InlineKeyboard, Keyboard } from 'grammy';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import {
  type BotFeature,
  FeatureOrder,
  TelegramFeature,
} from '../../../../platform/telegram/bot-feature.js';
import { sendMainMenu } from '../../../../platform/telegram/core.features.js';
import { coreMessages } from '../../../../platform/telegram/core.messages.js';
import { isMainMenuLabel, menuLabels } from '../../../../platform/telegram/main-menu.js';
import { showMessage } from '../../../../platform/telegram/ui.js';
import { formatRange } from '../../../booking/index.js';
import { type CityId, GeographyQueries } from '../../../geography/index.js';
import { IdentityQueries, PhoneGate } from '../../../identity/index.js';
import { needsModeration } from '../../../reviews/index.js';
import {
  type FeedRange,
  type LineupActor,
  LineupService,
} from '../../application/lineup.service.js';
import { LineupAlertsService } from '../../application/lineup-alerts.service.js';
import {
  COST_MAX,
  LINEUP_LEVELS,
  type Lineup,
  type LineupLevel,
  NEEDED_MAX,
  NOTE_MAX,
} from '../../domain/lineup.js';
import { LineupNotifier, mapUrl, phoneOf, requestKeyboard, short } from '../lineup-notifier.js';
import { changeErrors, joinErrors, lineupMessages, openErrors } from './lineup.messages.js';

const ID = '([0-9a-f]{24})';
const PAGE = 5;
const DRAFT = 'lineup';
const JOIN = 'lineup.join';
const AWAIT_COST = 'lineup.cost';
const AWAIT_NOTE = 'lineup.note';
const AWAIT_EDIT_NOTE = 'lineup.editNote';
/** Deep link: `t.me/<bot>?start=lu_<kod>` (kod `LU-` siz) */
export const LINEUP_LINK_PREFIX = 'lu_';
const COSTS = [10_000, 15_000, 20_000, 25_000, 30_000, 40_000, 50_000];
const RANGES: Record<string, FeedRange> = { t: 'TODAY', m: 'TOMORROW', a: 'ALL' };

interface Draft {
  bookingId: string;
  needed?: number;
  level?: LineupLevel | null;
  cost?: number | null;
  note?: string | null;
}

export const actorOf = (ctx: BotContext): LineupActor => ({
  userId: ctx.currentUser?.id ?? '',
  roles: ctx.currentUser?.roles ?? [],
  phone: ctx.currentUser?.phone ?? null,
});

/** "500 000", "25k", "25 ming", "25000 so'm" → so'm; noto'g'ri bo'lsa null */
export function parseCost(input: string): number | null {
  const s = input
    .toLowerCase()
    .replace(/so['ʻ`’]?m|сум/g, '')
    .trim();
  const match = /^(\d[\d\s.,]*)\s*(k|к|ming|тыс\.?)?$/.exec(s);
  if (!match) return null;
  const base = Number((match[1] as string).replace(/[\s.,]/g, ''));
  const value = match[2] ? base * 1000 : base;
  return Number.isInteger(value) && value >= 0 && value <= COST_MAX ? value : null;
}

/**
 * TZ 4.10 (LU-1…LU-12): lenta, kartochka, qo'shilish so'rovi, e'lon egasining qarori,
 * e'lon berish oqimi va boshqaruv. Tugmalar sessiyasiz ishlaydi (EC-T3): callback'da ID bor.
 */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE + 20)
export class LineupBotFeature implements BotFeature {
  readonly #logger = new Logger(LineupBotFeature.name);

  constructor(
    private readonly lineups: LineupService,
    private readonly notifier: LineupNotifier,
    private readonly identity: IdentityQueries,
    private readonly geography: GeographyQueries,
    private readonly phoneGate: PhoneGate,
    private readonly clock: Clock,
    private readonly alerts: LineupAlertsService,
  ) {
    phoneGate.onVerified(JOIN, (ctx, data) => this.askSize(ctx, data.lineupId as string));
  }

  register(bot: Composer<BotContext>): void {
    bot.hears(menuLabels('lineup'), (ctx) => this.feed(ctx, 'ALL', 0));
    bot.callbackQuery(/^lu:f:([tma]):(\d+)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.feed(ctx, RANGES[ctx.match[1] as string] ?? 'ALL', Number(ctx.match[2]));
    });
    bot.callbackQuery(new RegExp(`^lu:v:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      const lineup = await this.lineups.byId(ctx.match[1] as string);
      if (lineup) await this.showCard(ctx, lineup);
    });

    this.registerJoin(bot);
    this.registerAuthorDecisions(bot);
    this.registerOpenFlow(bot);
    this.registerManage(bot);

    bot.on('message:text', async (ctx, next) => {
      const step = ctx.session.awaiting;
      if (!step || isMainMenuLabel(ctx.message.text)) return next();
      const t = lineupMessages[ctx.lang];
      if (step.kind === AWAIT_COST) {
        const cost = parseCost(ctx.message.text);
        if (cost === null) return void (await ctx.reply(t.invalidCost));
        ctx.session.awaiting = undefined;
        await ctx.reply(t.saved, { reply_markup: { remove_keyboard: true } });
        return this.withDraft(ctx, (d) => {
          d.cost = cost;
          return this.askNote(ctx);
        });
      }
      if (step.kind === AWAIT_NOTE) {
        const note = ctx.message.text.trim();
        // EC-L17: e'lon qilishdan oldin, kiritish paytida
        if ([...note].length > NOTE_MAX || needsModeration(note))
          return void (await ctx.reply(t.invalidNote));
        ctx.session.awaiting = undefined;
        await ctx.reply(t.saved, { reply_markup: { remove_keyboard: true } });
        return this.withDraft(ctx, (d) => {
          d.note = note;
          return this.preview(ctx);
        });
      }
      if (step.kind === AWAIT_EDIT_NOTE) {
        const id = step.data?.lineupId as string;
        const r = await this.lineups.edit(actorOf(ctx), id, { note: ctx.message.text });
        if (!r.ok && (r.error === 'INVALID_NOTE' || r.error === 'INVALID'))
          return void (await ctx.reply(t.invalidNote));
        ctx.session.awaiting = undefined;
        if (!r.ok) return void (await sendMainMenu(ctx, changeErrors[ctx.lang][r.error]));
        await sendMainMenu(ctx, t.saved);
        return this.manage(ctx, r.value.lineup);
      }
      return next();
    });
  }

  // ─── Lenta va kartochka (LU-4) ────────────────────────────────────────────

  async feed(ctx: BotContext, range: FeedRange, page: number): Promise<void> {
    const t = lineupMessages[ctx.lang];
    const city = await this.cityOf(ctx);
    if (!city) return void (await ctx.reply(t.noCity));
    const { items, total } = await this.lineups.feed(
      { userId: ctx.currentUser?.id ?? null, cityId: city.id, timeZone: city.timezone },
      range,
      { limit: PAGE, offset: page * PAGE },
    );
    const key = (Object.entries(RANGES).find(([, v]) => v === range)?.[0] ?? 'a') as string;
    const kb = new InlineKeyboard();
    const lines: string[] = [];
    for (const l of items) {
      const c = await this.notifier.context(l);
      const when = c ? formatRange(l.range, c.timeZone, ctx.lang) : '';
      lines.push(t.feedLine({ when, venue: c?.venue.name ?? '—', left: l.seatsLeft }));
      kb.text(`🤝 ${when} · ${c?.venue.name ?? '—'}`, `lu:v:${l.id}`).row();
    }
    if (page > 0 || (page + 1) * PAGE < total) {
      if (page > 0) kb.text(t.btnPrev, `lu:f:${key}:${page - 1}`);
      if ((page + 1) * PAGE < total) kb.text(t.btnNext, `lu:f:${key}:${page + 1}`);
      kb.row();
    }
    const mark = (k: string, label: string) => (k === key ? `• ${label} •` : label);
    kb.text(mark('t', t.rangeToday), 'lu:f:t:0')
      .text(mark('m', t.rangeTomorrow), 'lu:f:m:0')
      .text(mark('a', t.rangeAll), 'lu:f:a:0')
      .row()
      .text(t.btnNew, 'lu:new')
      .text(t.btnMine, 'lu:mine')
      .row()
      .text(t.btnAlerts(await this.alerts.isEnabled(ctx.currentUser?.id ?? '')), 'lu:al:s');
    const text = items.length ? `${t.feedTitle(total)}\n\n${lines.join('\n')}` : t.feedEmpty;
    if (ctx.callbackQuery) await showMessage(ctx, text, kb);
    else await ctx.reply(text, { reply_markup: kb });
  }

  /** Kartochka: egasiga boshqaruv, qatnashchiga holat, boshqalarga "Qo'shilaman" (EC-L3, EC-L8) */
  async showCard(ctx: BotContext, lineup: Lineup, asNew = false): Promise<void> {
    const t = lineupMessages[ctx.lang];
    const userId = ctx.currentUser?.id;
    if (userId === lineup.authorId) return this.manage(ctx, lineup, asNew);
    const c = await this.notifier.context(lineup);
    let text = await this.notifier.card(lineup, ctx.lang, c);
    const kb = new InlineKeyboard();
    const mine = userId ? lineup.activeRequestOf(userId) : null;
    if (mine?.status === 'ACCEPTED') {
      text += `\n\n${t.yourRequestAccepted}`;
      kb.text(t.btnLeave, `lu:lv:${lineup.id}`).row();
    } else if (mine?.status === 'PENDING') {
      text += `\n\n${t.yourRequestPending}`;
      kb.text(t.btnWithdraw, `lu:wd:${lineup.id}`).row();
    } else if (lineup.isJoinableAt(this.clock.now())) {
      kb.text(t.btnJoin, `lu:j:${lineup.id}`).row();
    } else {
      text += `\n\n${lineup.status === 'FULL' ? t.statusFull : t.statusClosed}`;
    }
    const map = c ? mapUrl(c) : null;
    if (map) kb.url(t.btnMap, map);
    if (lineup.isActive) kb.url(t.btnShare, await this.shareUrl(ctx, lineup));
    kb.row().text(t.btnFeed, 'lu:f:a:0');
    if (ctx.callbackQuery && !asNew) await showMessage(ctx, text, kb);
    else await ctx.reply(text, { reply_markup: kb });
  }

  // ─── Qo'shilish (LU-5, LU-8, LU-9) ────────────────────────────────────────

  private registerJoin(bot: Composer<BotContext>): void {
    bot.callbackQuery(new RegExp(`^lu:j:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      const lineupId = ctx.match[1] as string;
      if (!(await this.phoneGate.require(ctx, { kind: JOIN, data: { lineupId } }))) return;
      await this.askSize(ctx, lineupId);
    });
    bot.callbackQuery(new RegExp(`^lu:js:${ID}:([1-3])$`), async (ctx) => {
      const r = await this.lineups.requestJoin(
        actorOf(ctx),
        ctx.match[1] as string,
        Number(ctx.match[2]),
      );
      if (!r.ok) return this.alert(ctx, joinErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery();
      const author = await this.identity.contactOf(r.value.lineup.authorId);
      await showMessage(ctx, lineupMessages[ctx.lang].requested(author?.displayName ?? '—'));
      await this.notifier.notifyRequest(r.value.lineup, r.value.request);
    });
    bot.callbackQuery(new RegExp(`^lu:wd:${ID}$`), async (ctx) => {
      const r = await this.lineups.withdraw(actorOf(ctx), ctx.match[1] as string);
      if (!r.ok) return this.alert(ctx, changeErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery({ text: lineupMessages[ctx.lang].withdrawn });
      await this.showCard(ctx, r.value.lineup);
    });
    bot.callbackQuery(new RegExp(`^lu:lv:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      const t = lineupMessages[ctx.lang];
      await showMessage(
        ctx,
        t.leaveConfirm,
        new InlineKeyboard()
          .text(t.btnYesLeave, `lu:lvy:${ctx.match[1]}`)
          .row()
          .text(t.btnBack, `lu:v:${ctx.match[1]}`),
      );
    });
    bot.callbackQuery(new RegExp(`^lu:lvy:${ID}$`), async (ctx) => {
      const r = await this.lineups.leave(actorOf(ctx), ctx.match[1] as string);
      if (!r.ok) return this.alert(ctx, changeErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery();
      await showMessage(ctx, lineupMessages[ctx.lang].left);
      await this.notifier.notifyChanges(r.value, ctx.currentUser?.id ?? null);
    });
  }

  /** EC-L12: faqat qolgan joyga sig'adigan tugmalar; bitta variant bo'lsa — darhol so'rov */
  private async askSize(ctx: BotContext, lineupId: string): Promise<void> {
    const lineup = await this.lineups.byId(lineupId);
    if (!lineup) return;
    const t = lineupMessages[ctx.lang];
    const sizes = lineup.isJoinableAt(this.clock.now()) ? lineup.partySizes() : [];
    if (sizes.length === 0) return void (await ctx.reply(joinErrors[ctx.lang].NOT_OPEN));
    const kb = new InlineKeyboard();
    for (const n of sizes) kb.text(t.size(n), `lu:js:${lineupId}:${n}`);
    kb.row().text(t.btnBack, `lu:v:${lineupId}`);
    await showMessage(ctx, t.askSize, kb);
  }

  // ─── E'lon egasining qarori (LU-6, LU-7) ─────────────────────────────────

  private registerAuthorDecisions(bot: Composer<BotContext>): void {
    bot.callbackQuery(new RegExp(`^lu:([ad]):${ID}:${ID}$`), async (ctx) => {
      const [, action, lineupId, userId] = ctx.match as unknown as [string, string, string, string];
      const actor = actorOf(ctx);
      const joiner = await this.identity.contactOf(userId);
      const name = joiner?.displayName ?? '—';
      const t = lineupMessages[ctx.lang];
      if (action === 'a') {
        const r = await this.lineups.accept(actor, lineupId, userId);
        if (!r.ok) return this.decisionFailed(ctx, changeErrors[ctx.lang][r.error]);
        await ctx.answerCallbackQuery();
        const text = r.value.accepted
          ? t.toAuthorAccepted({ name, phone: phoneOf(joiner), left: r.value.lineup.seatsLeft })
          : joinErrors[ctx.lang].NO_SEATS;
        await this.appendToMessage(ctx, text);
        await this.notifier.notifyChanges(r.value, actor.userId);
        return;
      }
      const r = await this.lineups.decline(actor, lineupId, userId);
      if (!r.ok) return this.decisionFailed(ctx, changeErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery();
      await this.appendToMessage(ctx, `❌ ${name}`);
      await this.notifier.notifyChanges(r.value, actor.userId);
    });
  }

  /** Eski xabardagi tugma (EC-T3): sababni ko'rsatib, tugmalarni olib tashlaymiz */
  private async decisionFailed(ctx: BotContext, text: string): Promise<void> {
    await ctx.answerCallbackQuery({ text, show_alert: true });
    await ctx.editMessageReplyMarkup().catch(() => undefined);
  }

  private async appendToMessage(ctx: BotContext, line: string): Promise<void> {
    const old = ctx.callbackQuery?.message?.text;
    await showMessage(ctx, old ? `${old}\n\n${line}` : line, new InlineKeyboard());
  }

  // ─── E'lon berish (LU-1…LU-3) ────────────────────────────────────────────

  private registerOpenFlow(bot: Composer<BotContext>): void {
    bot.callbackQuery('lu:new', async (ctx) => {
      await ctx.answerCallbackQuery();
      const t = lineupMessages[ctx.lang];
      const eligible = await this.lineups.eligibleBookings(actorOf(ctx));
      if (eligible.length === 0)
        return void (await showMessage(
          ctx,
          t.noBookings,
          new InlineKeyboard().text(t.btnFeed, 'lu:f:a:0'),
        ));
      if (eligible.length === 1) return this.startDraft(ctx, eligible[0]?.booking.id as string);
      const kb = new InlineKeyboard();
      for (const e of eligible)
        kb.text(
          `🏟 ${e.context.venue.name} · ${formatRange(e.booking.range, e.context.timeZone, ctx.lang)}`,
          `lu:nb:${e.booking.id}`,
        ).row();
      await showMessage(ctx, t.chooseBooking, kb);
    });
    // TZ LU-2: "📅 Mening bandlovlarim"dagi tugma ham shu yerga keladi
    bot.callbackQuery(new RegExp(`^lu:nb:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.startDraft(ctx, ctx.match[1] as string);
    });
    bot.callbackQuery(/^lu:nn:(\d{1,2})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.withDraft(ctx, (d) => {
        d.needed = Number(ctx.match[1]);
        const t = lineupMessages[ctx.lang];
        const kb = new InlineKeyboard();
        for (const l of LINEUP_LEVELS) kb.text(t.level(l), `lu:nl:${l}`);
        kb.row().text(t.levelAny, 'lu:nl:x');
        return showMessage(ctx, t.askLevel, kb);
      });
    });
    bot.callbackQuery(/^lu:nl:(CASUAL|MEDIUM|STRONG|x)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.withDraft(ctx, (d) => {
        d.level = ctx.match[1] === 'x' ? null : (ctx.match[1] as LineupLevel);
        return this.askCost(ctx);
      });
    });
    bot.callbackQuery(/^lu:nc:(x|\d+)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.withDraft(ctx, (d) => {
        d.cost = ctx.match[1] === 'x' ? null : Number(ctx.match[1]);
        return this.askNote(ctx);
      });
    });
    bot.callbackQuery('lu:nco', async (ctx) => {
      await ctx.answerCallbackQuery();
      ctx.session.awaiting = { kind: AWAIT_COST };
      await ctx.reply(lineupMessages[ctx.lang].askCostText, { reply_markup: cancelKeyboard(ctx) });
    });
    bot.callbackQuery('lu:nt', async (ctx) => {
      await ctx.answerCallbackQuery();
      ctx.session.awaiting = undefined;
      await this.withDraft(ctx, (d) => {
        d.note = null;
        return this.preview(ctx);
      });
    });
    bot.callbackQuery('lu:nq', async (ctx) => {
      await ctx.answerCallbackQuery();
      this.saveDraft(ctx, null);
      await showMessage(ctx, coreMessages[ctx.lang].cancelled);
    });
    bot.callbackQuery('lu:np', async (ctx) => {
      const draft = this.draft(ctx);
      const t = lineupMessages[ctx.lang];
      if (!draft?.needed) return this.alert(ctx, t.draftLost);
      const r = await this.lineups.open(actorOf(ctx), {
        bookingId: draft.bookingId,
        needed: draft.needed,
        level: draft.level ?? null,
        costPerPerson: draft.cost ?? null,
        note: draft.note ?? null,
      });
      if (!r.ok) return this.alert(ctx, openErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery();
      this.saveDraft(ctx, null);
      await showMessage(
        ctx,
        t.published,
        new InlineKeyboard()
          .url(t.btnShare, await this.shareUrl(ctx, r.value))
          .row()
          .text(t.btnManage, `lu:m:${r.value.id}`),
      );
      // LU-13: obunachilarga — javobni kechiktirmaslik uchun fonda (xabarnoma — yon ta'sir)
      void this.notifier
        .sendAlerts(r.value)
        .catch((err: unknown) => this.#logger.warn({ err }, 'Lineup alerts failed'));
    });
  }

  private async startDraft(ctx: BotContext, bookingId: string): Promise<void> {
    const t = lineupMessages[ctx.lang];
    const eligible = (await this.lineups.eligibleBookings(actorOf(ctx))).find(
      (e) => e.booking.id === bookingId,
    );
    if (!eligible) return void (await ctx.reply(openErrors[ctx.lang].NOT_ELIGIBLE));
    this.saveDraft(ctx, { bookingId });
    const kb = new InlineKeyboard();
    for (let n = 1; n <= NEEDED_MAX; n++) {
      kb.text(String(n), `lu:nn:${n}`);
      if (n === 5) kb.row();
    }
    await showMessage(
      ctx,
      t.askNeeded(formatRange(eligible.booking.range, eligible.context.timeZone, ctx.lang)),
      kb,
    );
  }

  private askCost(ctx: BotContext): Promise<void> {
    const t = lineupMessages[ctx.lang];
    const kb = new InlineKeyboard().text(t.costNone, 'lu:nc:x').text(t.costFree, 'lu:nc:0').row();
    COSTS.forEach((c, i) => {
      kb.text(`${c / 1000}k`, `lu:nc:${c}`);
      if (i === 3) kb.row();
    });
    kb.row().text(t.costOther, 'lu:nco');
    return showMessage(ctx, t.askCost, kb);
  }

  private async askNote(ctx: BotContext): Promise<void> {
    const t = lineupMessages[ctx.lang];
    ctx.session.awaiting = { kind: AWAIT_NOTE };
    await ctx.reply(t.askNote, {
      reply_markup: new InlineKeyboard().text(t.btnSkip, 'lu:nt'),
    });
  }

  private async preview(ctx: BotContext): Promise<void> {
    const draft = this.draft(ctx);
    const t = lineupMessages[ctx.lang];
    const eligible = (await this.lineups.eligibleBookings(actorOf(ctx))).find(
      (e) => e.booking.id === draft?.bookingId,
    );
    if (!draft?.needed || !eligible) return void (await ctx.reply(t.draftLost));
    const userId = ctx.currentUser?.id ?? '';
    const card = t.card({
      needed: draft.needed,
      seatsLeft: draft.needed,
      venue: eligible.context.venue.name,
      pitch: eligible.context.pitchName,
      landmark: eligible.context.venue.landmarkText,
      when: formatRange(eligible.booking.range, eligible.context.timeZone, ctx.lang),
      level: draft.level ? t.level(draft.level) : null,
      cost: this.notifier.cost(draft.cost ?? null, ctx.lang),
      note: draft.note ?? null,
      author: ctx.currentUser?.displayName ?? '—',
      reputation: await this.notifier.reputation(userId, ctx.lang),
    });
    await ctx.reply(t.preview(card), {
      reply_markup: new InlineKeyboard()
        .text(t.btnPublish, 'lu:np')
        .row()
        .text(t.btnCancel, 'lu:nq'),
    });
  }

  private draft(ctx: BotContext): Draft | null {
    return (ctx.session.drafts?.[DRAFT] as Draft | undefined) ?? null;
  }

  private saveDraft(ctx: BotContext, draft: Draft | null): void {
    const drafts = { ...(ctx.session.drafts ?? {}) };
    if (draft) drafts[DRAFT] = { ...draft };
    else delete drafts[DRAFT];
    ctx.session.drafts = drafts;
  }

  private async withDraft(ctx: BotContext, fn: (d: Draft) => Promise<void>): Promise<void> {
    const draft = this.draft(ctx);
    if (!draft) return void (await ctx.reply(lineupMessages[ctx.lang].draftLost));
    const p = fn(draft);
    this.saveDraft(ctx, draft);
    await p;
  }

  // ─── Boshqaruv (LU-9…LU-11) ──────────────────────────────────────────────

  private registerManage(bot: Composer<BotContext>): void {
    bot.callbackQuery('lu:mine', async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.mine(ctx);
    });

    // LU-13: "Odam kerak" xabarlari — lenta, sozlamalar (`lu:al:s`) va xabarning o'zidan
    // `x` — xabarning o'zidagi "🔕 O'chirish": kartochka qoladi, faqat tugmalar olinadi
    bot.callbackQuery('lu:al:x', async (ctx) => {
      const userId = ctx.currentUser?.id;
      if (userId) await this.alerts.setEnabled(userId, null, false);
      await ctx.answerCallbackQuery({ text: lineupMessages[ctx.lang].alertsOff, show_alert: true });
      await ctx.editMessageReplyMarkup().catch(() => undefined);
    });
    bot.callbackQuery(/^lu:al:(s|on|off)$/, async (ctx) => {
      const userId = ctx.currentUser?.id;
      if (!userId) return void (await ctx.answerCallbackQuery());
      const t = lineupMessages[ctx.lang];
      const action = ctx.match[1];
      if (action === 's') await ctx.answerCallbackQuery();
      else {
        const city = await this.cityOf(ctx);
        await this.alerts.setEnabled(userId, city?.id ?? null, action === 'on');
        await ctx.answerCallbackQuery({ text: action === 'on' ? t.alertsOn : t.alertsOff });
      }
      const on = await this.alerts.isEnabled(userId);
      await showMessage(
        ctx,
        t.alertsScreen(on),
        new InlineKeyboard()
          .text(on ? t.btnAlertsDisable : t.btnAlertsOn, on ? 'lu:al:off' : 'lu:al:on')
          .row()
          .text(t.btnFeed, 'lu:f:a:0'),
      );
    });
    bot.callbackQuery(new RegExp(`^lu:m:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      const lineup = await this.lineups.byId(ctx.match[1] as string);
      if (lineup && lineup.authorId === ctx.currentUser?.id) await this.manage(ctx, lineup);
    });
    bot.callbackQuery(new RegExp(`^lu:ppl:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      const lineup = await this.lineups.byId(ctx.match[1] as string);
      if (lineup && lineup.authorId === ctx.currentUser?.id) await this.people(ctx, lineup);
    });
    bot.callbackQuery(new RegExp(`^lu:rm:${ID}:${ID}$`), async (ctx) => {
      const r = await this.lineups.remove(
        actorOf(ctx),
        ctx.match[1] as string,
        ctx.match[2] as string,
      );
      if (!r.ok) return this.alert(ctx, changeErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery();
      await this.people(ctx, r.value.lineup);
      await this.notifier.notifyChanges(r.value, ctx.currentUser?.id ?? null);
    });
    bot.callbackQuery(new RegExp(`^lu:en:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      const lineup = await this.lineups.byId(ctx.match[1] as string);
      if (!lineup || lineup.authorId !== ctx.currentUser?.id) return;
      const kb = new InlineKeyboard();
      for (let n = Math.max(1, lineup.acceptedCount); n <= NEEDED_MAX; n++) {
        kb.text(n === lineup.needed ? `• ${n} •` : String(n), `lu:enx:${lineup.id}:${n}`);
        if (kb.inline_keyboard.at(-1)?.length === 5) kb.row();
      }
      kb.row().text(lineupMessages[ctx.lang].btnBack, `lu:m:${lineup.id}`);
      const c = await this.notifier.context(lineup);
      const when = c ? formatRange(lineup.range, c.timeZone, ctx.lang) : '';
      await showMessage(ctx, lineupMessages[ctx.lang].askNeeded(when), kb);
    });
    bot.callbackQuery(new RegExp(`^lu:enx:${ID}:(\\d{1,2})$`), async (ctx) => {
      const r = await this.lineups.edit(actorOf(ctx), ctx.match[1] as string, {
        needed: Number(ctx.match[2]),
      });
      if (!r.ok) return this.alert(ctx, changeErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery({ text: lineupMessages[ctx.lang].saved });
      await this.manage(ctx, r.value.lineup);
      await this.notifier.notifyChanges(r.value, ctx.currentUser?.id ?? null);
    });
    bot.callbackQuery(new RegExp(`^lu:et:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      ctx.session.awaiting = { kind: AWAIT_EDIT_NOTE, data: { lineupId: ctx.match[1] } };
      await ctx.reply(lineupMessages[ctx.lang].askNote, { reply_markup: cancelKeyboard(ctx) });
    });
    bot.callbackQuery(new RegExp(`^lu:cl:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery();
      const t = lineupMessages[ctx.lang];
      await showMessage(
        ctx,
        t.closeConfirm,
        new InlineKeyboard()
          .text(t.btnYesClose, `lu:cly:${ctx.match[1]}`)
          .row()
          .text(t.btnBack, `lu:m:${ctx.match[1]}`),
      );
    });
    bot.callbackQuery(new RegExp(`^lu:cly:${ID}$`), async (ctx) => {
      const r = await this.lineups.close(actorOf(ctx), ctx.match[1] as string);
      if (!r.ok) return this.alert(ctx, changeErrors[ctx.lang][r.error]);
      await ctx.answerCallbackQuery();
      await showMessage(ctx, lineupMessages[ctx.lang].closed);
      await this.notifier.notifyChanges(r.value, ctx.currentUser?.id ?? null);
    });
  }

  private async mine(ctx: BotContext): Promise<void> {
    const t = lineupMessages[ctx.lang];
    const { authored, joined } = await this.lineups.mine(ctx.currentUser?.id ?? '');
    const kb = new InlineKeyboard();
    const label = async (l: Lineup) => {
      const c = await this.notifier.context(l);
      return `${c ? formatRange(l.range, c.timeZone, ctx.lang) : ''} · ${c?.venue.name ?? '—'}`;
    };
    for (const l of authored) kb.text(`📣 ${await label(l)}`, `lu:m:${l.id}`).row();
    for (const l of joined) {
      const icon =
        l.activeRequestOf(ctx.currentUser?.id ?? '')?.status === 'ACCEPTED' ? '✅' : '⏳';
      kb.text(`${icon} ${await label(l)}`, `lu:v:${l.id}`).row();
    }
    kb.text(t.btnFeed, 'lu:f:a:0');
    const text =
      authored.length + joined.length === 0
        ? t.mineEmpty
        : [
            t.mineTitle,
            authored.length ? `\n${t.mineAuthored} ${authored.length}` : null,
            joined.length ? `${t.mineJoined} ${joined.length}` : null,
          ]
            .filter(Boolean)
            .join('\n');
    await showMessage(ctx, text, kb);
  }

  private async manage(ctx: BotContext, lineup: Lineup, asNew = false): Promise<void> {
    const t = lineupMessages[ctx.lang];
    const card = await this.notifier.card(lineup, ctx.lang);
    const kb = new InlineKeyboard();
    if (lineup.isActive) {
      kb.text(
        `${t.btnPeople} (${lineup.accepted.length + lineup.pending.length})`,
        `lu:ppl:${lineup.id}`,
      )
        .row()
        .text(t.btnEditNeeded, `lu:en:${lineup.id}`)
        .row()
        .text(t.btnEditNote, `lu:et:${lineup.id}`)
        .row()
        .url(t.btnShare, await this.shareUrl(ctx, lineup))
        .row()
        .text(t.btnClose, `lu:cl:${lineup.id}`)
        .row();
    }
    kb.text(t.btnMine, 'lu:mine');
    const text = lineup.isActive
      ? t.manageTitle(card, lineup.acceptedCount, lineup.pending.length)
      : `${card}\n\n${t.statusClosed}`;
    if (ctx.callbackQuery && !asNew) await showMessage(ctx, text, kb);
    else await ctx.reply(text, { reply_markup: kb });
  }

  /** LU-6, LU-9: qabul qilinganlar (raqami bilan) va kutayotganlar (qaror tugmalari) */
  private async people(ctx: BotContext, lineup: Lineup): Promise<void> {
    const t = lineupMessages[ctx.lang];
    const lines: string[] = [];
    const kb = new InlineKeyboard();
    for (const r of lineup.accepted) {
      const u = await this.identity.contactOf(r.userId);
      const name = u?.displayName ?? '—';
      lines.push(t.personAccepted(name, r.size, phoneOf(u)));
      kb.text(t.btnRemove(short(name)), `lu:rm:${lineup.id}:${r.userId}`).row();
    }
    for (const r of lineup.pending) {
      const u = await this.identity.contactOf(r.userId);
      const name = u?.displayName ?? '—';
      lines.push(t.personPending(name, r.size));
      const row = requestKeyboard(ctx.lang, lineup.id, r.userId, name).inline_keyboard[0] ?? [];
      kb.row(...row).row();
    }
    kb.text(t.btnBack, `lu:m:${lineup.id}`);
    await showMessage(
      ctx,
      lines.length ? `${t.peopleTitle}\n\n${lines.join('\n')}` : t.peopleEmpty,
      kb,
    );
  }

  // ─── Yordamchilar ────────────────────────────────────────────────────────

  /** LU-12: Telegram ulashish oynasi — deep link bilan */
  private async shareUrl(ctx: BotContext, lineup: Lineup): Promise<string> {
    const c = await this.notifier.context(lineup);
    const link = `https://t.me/${ctx.me.username}?start=${LINEUP_LINK_PREFIX}${lineup.code.slice(3)}`;
    const text = lineupMessages[ctx.lang].shareText({
      needed: lineup.seatsLeft,
      venue: c?.venue.name ?? '',
      when: c ? formatRange(lineup.range, c.timeZone, ctx.lang) : '',
    });
    return `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
  }

  /** Foydalanuvchi shahri; tanlanmagan bo'lsa — yagona faol shahar (EC-C1) */
  private async cityOf(ctx: BotContext): Promise<{ id: string; timezone: string } | null> {
    const id = ctx.currentUser?.cityId;
    if (id) {
      const city = await this.geography.getCity(id as CityId);
      if (city) return { id: city.id, timezone: city.timezone };
    }
    const active = await this.geography.listCities({ activeOnly: true });
    return active.length === 1 && active[0]
      ? { id: active[0].id, timezone: active[0].timezone }
      : null;
  }

  private async alert(ctx: BotContext, text: string): Promise<void> {
    await ctx.answerCallbackQuery({ text, show_alert: true });
  }
}

function cancelKeyboard(ctx: BotContext) {
  return new Keyboard().text(coreMessages[ctx.lang].cancel).resized().oneTime();
}

/** TZ LU-12, EC-L9: `/start lu_<kod>` — Identity'ning /start'idan oldin (deep link kabi) */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE - 5)
export class LineupDeepLinkBotFeature implements BotFeature {
  constructor(
    private readonly lineups: LineupService,
    private readonly bot: LineupBotFeature,
  ) {}

  register(bot: Composer<BotContext>): void {
    bot.command('start', async (ctx, next) => {
      const payload = ctx.match.trim();
      if (!payload.startsWith(LINEUP_LINK_PREFIX)) return next();
      const lineup = await this.lineups.byCode(`LU-${payload.slice(LINEUP_LINK_PREFIX.length)}`);
      if (!lineup) {
        await sendMainMenu(ctx, joinErrors[ctx.lang].NOT_FOUND);
        return;
      }
      await this.bot.showCard(ctx, lineup, true);
      await sendMainMenu(ctx);
    });
  }
}
