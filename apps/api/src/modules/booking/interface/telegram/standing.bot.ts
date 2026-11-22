import { Injectable } from '@nestjs/common';
import {
  addDays,
  type Language,
  type LocalDate,
  type Money,
  PhoneNumber,
  TimeRange,
  zonedParts,
  zonedToUtc,
} from '@polya/shared-kernel';
import { type Composer, InlineKeyboard, Keyboard } from 'grammy';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import {
  type BotFeature,
  FeatureOrder,
  TelegramFeature,
} from '../../../../platform/telegram/bot-feature.js';
import { sendMainMenu } from '../../../../platform/telegram/core.features.js';
import { coreMessages } from '../../../../platform/telegram/core.messages.js';
import { hasRole } from '../../../../platform/telegram/guards.js';
import { isMainMenuLabel } from '../../../../platform/telegram/main-menu.js';
import { TelegramMessenger } from '../../../../platform/telegram/telegram-messenger.js';
import { showMessage } from '../../../../platform/telegram/ui.js';
import { CatalogQueries, type PitchContext } from '../../../catalog/index.js';
import { IdentityQueries, PhoneGate } from '../../../identity/index.js';
import { AvailabilityService } from '../../../scheduling/index.js';
import { BookingService } from '../../application/booking.service.js';
import {
  type SeriesCommitOutcome,
  type SeriesReleaseOutcome,
  StandingBookingService,
} from '../../application/standing-booking.service.js';
import type { Booking } from '../../domain/booking.js';
import { isUnreliable } from '../../domain/reputation.js';
import type { StandingBooking } from '../../domain/standing-booking.js';
import { bookingErrors, formatSum, ownerText } from './booking.messages.js';
import { actorOf } from './booking-flow.bot.js';
import { formatRange, formatTime } from './booking-format.js';
import { standingOwnerText as ot, standingMessages as sm } from './standing.messages.js';

const ID = '([0-9a-f]{24})';
const SUBMIT = 'standing.submit';
const AWAIT_GUEST = 'standing.guest';
const AWAIT_CANCEL = 'standing.ownerCancel';
/** SB-2: "1 / 2 / 3 oy" tugmalari */
const TERMS = [4, 8, 12] as const;

/**
 * TZ 4.4.2 (bot): o'yinchi so'rovi, Owner tasdig'i, haftalik eslatma (SB-8), o'tkazish (SB-6),
 * uzaytirish (SB-9), "Doimiy bronlarim" (SB-13) va Owner'ning doimiy bronlari (SB-1b/c, SB-10).
 */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE + 15)
export class StandingBotFeature implements BotFeature {
  constructor(
    private readonly standing: StandingBookingService,
    private readonly bookings: BookingService,
    private readonly catalog: CatalogQueries,
    private readonly availability: AvailabilityService,
    private readonly identity: IdentityQueries,
    private readonly messenger: TelegramMessenger,
    private readonly phoneGate: PhoneGate,
  ) {
    phoneGate.onVerified(SUBMIT, (ctx, data) =>
      this.submit(
        ctx,
        data.pitchId as string,
        Number(data.sec),
        Number(data.hours),
        Number(data.weeks),
      ),
    );
  }

  register(bot: Composer<BotContext>): void {
    // --- o'yinchi ---
    bot.callbackQuery(new RegExp(`^sb:n:${ID}:(\\d+):([1-4])$`), (ctx) =>
      this.ack(ctx, () =>
        this.summary(ctx, ctx.match[1] as string, Number(ctx.match[2]), Number(ctx.match[3])),
      ),
    );
    bot.callbackQuery(new RegExp(`^sb:ok:${ID}:(\\d+):([1-4]):(0|4|8|12)$`), (ctx) =>
      this.ack(ctx, async () => {
        const [pitchId, sec, hours, weeks] = [
          ctx.match[1] as string,
          Number(ctx.match[2]),
          Number(ctx.match[3]),
          Number(ctx.match[4]),
        ];
        if (
          !(await this.phoneGate.require(ctx, {
            kind: SUBMIT,
            data: { pitchId, sec, hours, weeks },
          }))
        )
          return;
        await this.submit(ctx, pitchId, sec, hours, weeks);
      }),
    );
    bot.callbackQuery(new RegExp(`^sb:y:${ID}$`), async (ctx) => {
      await ctx.answerCallbackQuery({ text: sm[ctx.lang].coming });
      // Faqat "do'stlarga yuborish" qoladi
      const share = ctx.callbackQuery.message?.reply_markup?.inline_keyboard
        .flat()
        .find((b) => 'url' in b);
      const kb =
        share && 'url' in share ? new InlineKeyboard().url(share.text, share.url) : undefined;
      await ctx.editMessageReplyMarkup(kb ? { reply_markup: kb } : {}).catch(() => undefined);
    });
    bot.callbackQuery(new RegExp(`^sb:(s|sx):${ID}$`), (ctx) =>
      this.skip(ctx, ctx.match[2] as string, ctx.match[1] === 'sx'),
    );
    bot.callbackQuery('sb:mine', (ctx) => this.ack(ctx, () => this.mine(ctx)));
    bot.callbackQuery(new RegExp(`^sb:v:${ID}$`), (ctx) =>
      this.ack(ctx, () => this.details(ctx, ctx.match[1] as string)),
    );
    bot.callbackQuery(new RegExp(`^sb:xe:${ID}$`), (ctx) =>
      this.ack(ctx, () =>
        showMessage(
          ctx,
          sm[ctx.lang].btnExtendMenu,
          extendKeyboard(ctx.lang, ctx.match[1] as string),
        ),
      ),
    );
    bot.callbackQuery(new RegExp(`^sb:x:${ID}:(0|4|8)$`), (ctx) =>
      this.extend(ctx, ctx.match[1] as string, Number(ctx.match[2])),
    );
    bot.callbackQuery(new RegExp(`^sb:pc:${ID}$`), (ctx) =>
      this.ack(ctx, async () => {
        const t = sm[ctx.lang];
        await showMessage(
          ctx,
          t.cancelSeriesConfirm,
          new InlineKeyboard()
            .text(t.btnYesCancel, `sb:pcy:${ctx.match[1]}`)
            .row()
            .text(t.btnBack, `sb:v:${ctx.match[1]}`),
        );
      }),
    );
    bot.callbackQuery(new RegExp(`^sb:pcy:${ID}$`), async (ctx) => {
      const t = sm[ctx.lang];
      const r = await this.standing.cancelByPlayer(actorOf(ctx), ctx.match[1] as string);
      if (!r.ok) return void (await ctx.answerCallbackQuery({ text: t.cannot, show_alert: true }));
      await ctx.answerCallbackQuery();
      await showMessage(ctx, t.seriesCancelled);
      const c = await this.catalog.pitchContext(r.value.series.pitchId);
      if (c) {
        const name = ctx.currentUser?.displayName ?? ctx.from?.first_name ?? "O'yinchi";
        await this.toManagers(
          c,
          ot.cancelledByPlayer(name, c.venue.name, this.every(r.value.series, c, 'uz')),
        );
      }
    });

    // --- Owner / Staff ---
    const owner = bot.filter(
      (ctx) => hasRole(ctx, 'OWNER') || hasRole(ctx, 'STAFF') || hasRole(ctx, 'ADMIN'),
    );
    owner.callbackQuery(new RegExp(`^sb:c:${ID}$`), (ctx) =>
      this.decide(ctx, ctx.match[1] as string, 'confirm'),
    );
    owner.callbackQuery(new RegExp(`^sb:r:${ID}$`), (ctx) =>
      this.decide(ctx, ctx.match[1] as string, 'reject'),
    );
    owner.callbackQuery('sb:own', (ctx) => this.ack(ctx, () => this.ownerList(ctx)));
    owner.callbackQuery(new RegExp(`^sb:ov:${ID}$`), (ctx) =>
      this.ack(ctx, () => this.ownerDetails(ctx, ctx.match[1] as string)),
    );
    owner.callbackQuery(new RegExp(`^sb:oc:${ID}$`), (ctx) =>
      this.ack(ctx, async () => {
        ctx.session.awaiting = { kind: AWAIT_CANCEL, data: { seriesId: ctx.match[1] } };
        await ctx.reply(ot.askReason, {
          reply_markup: new Keyboard().text(coreMessages[ctx.lang].cancel).resized().oneTime(),
        });
      }),
    );
    owner.callbackQuery(new RegExp(`^sb:om:${ID}:(\\d+)$`), (ctx) =>
      this.ack(ctx, async () => {
        const kb = new InlineKeyboard();
        for (let h = 1; h <= 4; h++) kb.text(`${h}`, `sb:omh:${ctx.match[1]}:${ctx.match[2]}:${h}`);
        await showMessage(ctx, ot.chooseHours, kb);
      }),
    );
    owner.callbackQuery(new RegExp(`^sb:omh:${ID}:(\\d+):([1-4])$`), (ctx) =>
      this.ack(ctx, async () => {
        ctx.session.awaiting = {
          kind: AWAIT_GUEST,
          data: { pitchId: ctx.match[1], sec: Number(ctx.match[2]), hours: Number(ctx.match[3]) },
        };
        await ctx.reply(ot.askGuest, {
          reply_markup: new Keyboard().text(coreMessages[ctx.lang].cancel).resized().oneTime(),
        });
      }),
    );
    owner.on('message:text', async (ctx, next) => {
      const step = ctx.session.awaiting;
      if (!step || isMainMenuLabel(ctx.message.text)) return next();
      if (step.kind === AWAIT_GUEST) return this.onGuest(ctx, step.data ?? {}, ctx.message.text);
      if (step.kind === AWAIT_CANCEL)
        return this.onCancelReason(ctx, step.data?.seriesId as string, ctx.message.text);
      return next();
    });
  }

  // --- o'yinchi oqimi ---

  private async summary(
    ctx: BotContext,
    pitchId: string,
    sec: number,
    hours: number,
  ): Promise<void> {
    const t = sm[ctx.lang];
    const c = await this.catalog.pitchContext(pitchId);
    if (!c) return;
    const q = await this.availability.quote({
      pitchId,
      start: new Date(sec * 1000),
      hours,
      timeZone: c.timeZone,
    });
    if (!q.ok) return void (await ctx.reply(bookingErrors[ctx.lang][q.error]));
    const kb = new InlineKeyboard()
      .text(t.btnOpenEnded, `sb:ok:${pitchId}:${sec}:${hours}:0`)
      .row();
    for (const w of TERMS) kb.text(t.btnWeeks(w), `sb:ok:${pitchId}:${sec}:${hours}:${w}`);
    kb.row().text(t.btnBack, `bk:d:${pitchId}:${sec}:${hours}`);
    const weekday = zonedParts(new Date(sec * 1000), c.timeZone).weekday;
    await showMessage(
      ctx,
      t.summary({
        venue: c.venue.name,
        pitch: c.pitchName,
        every: t.every(t.weekday(weekday), timeSpan(q.quote.range, c.timeZone)),
        first: formatRange(q.quote.range, c.timeZone, ctx.lang),
        price: formatSum(q.quote.total.amount),
      }) + t.rules,
      kb,
    );
  }

  private async submit(
    ctx: BotContext,
    pitchId: string,
    sec: number,
    hours: number,
    weeks: number,
  ): Promise<void> {
    const t = sm[ctx.lang];
    const r = await this.standing.request(actorOf(ctx), {
      pitchId,
      start: new Date(sec * 1000),
      hours,
      endsOn: null,
      ...(weeks > 0 ? { weeks } : {}),
    });
    if (!r.ok) {
      const text =
        r.error === 'TOO_MANY_STANDING'
          ? tooMany(ctx.lang)
          : r.error === 'DUPLICATE'
            ? bookingErrors[ctx.lang].DUPLICATE
            : bookingErrors[ctx.lang][r.error];
      return void (await ctx.reply(text));
    }
    const { series, context, conflicts, price } = r.value;
    let text = t.requested({
      code: series.code,
      phones: context.venue.phones.map((p) => p.format()).join(', '),
      ttl: formatTime(series.expiresAt ?? new Date(), context.timeZone),
    });
    if (conflicts.length) text += t.busyDates(conflicts.map(shortDate).join(', '));
    await ctx.reply(text);
    await this.notifyOwnerRequest(series, context, conflicts, price);
  }

  private async skip(ctx: BotContext, bookingId: string, confirmEnd: boolean): Promise<void> {
    const t = sm[ctx.lang];
    const r = await this.standing.skipWeek(actorOf(ctx), bookingId, confirmEnd);
    if (!r.ok && r.error === 'WOULD_END_SERIES') {
      await ctx.answerCallbackQuery();
      const check = (await this.standing.skipPreview(actorOf(ctx), bookingId)) ?? {
        consecutive: 0,
        inWindow: 0,
      };
      return void (await ctx.reply(t.skipLimit(check.consecutive, check.inWindow), {
        reply_markup: new InlineKeyboard()
          .text(t.btnEndAnyway, `sb:sx:${bookingId}`)
          .row()
          .text(t.btnKeep, `sb:y:${bookingId}`),
      }));
    }
    if (!r.ok) return void (await ctx.answerCallbackQuery({ text: t.cannot, show_alert: true }));
    await ctx.answerCallbackQuery();
    if (r.value.kind === 'SKIPPED') {
      await showMessage(ctx, t.skipped + (r.value.booking.lateCancel ? t.skippedLate : ''));
      return;
    }
    await showMessage(ctx, t.seriesEnded);
    const c = await this.catalog.pitchContext(r.value.series.pitchId);
    if (c) {
      const name = ctx.currentUser?.displayName ?? ctx.from?.first_name ?? "O'yinchi";
      await this.toManagers(
        c,
        ot.terminated(
          name,
          c.venue.name,
          this.every(r.value.series, c, 'uz'),
          sm.uz.reason('SKIP_LIMIT'),
        ),
      );
    }
  }

  private async mine(ctx: BotContext): Promise<void> {
    const t = sm[ctx.lang];
    const list = await this.standing.mine(ctx.currentUser?.id ?? '');
    const kb = new InlineKeyboard();
    const lines: string[] = [];
    for (const o of list) {
      const c = await this.catalog.pitchContext(o.series.pitchId);
      if (!c) continue;
      const label = `${o.series.status === 'PENDING' ? '🟡' : '🔁'} ${c.venue.name} · ${this.every(o.series, c, ctx.lang)}`;
      lines.push(`${label} · ${t.status(o.series.status)}`);
      kb.text(label, `sb:v:${o.series.id}`).row();
    }
    kb.text(t.btnBack, 'bk:mine');
    await showMessage(
      ctx,
      lines.length ? `${t.mineTitle}\n\n${lines.join('\n')}` : t.mineEmpty,
      kb,
    );
  }

  private async details(ctx: BotContext, seriesId: string): Promise<void> {
    const t = sm[ctx.lang];
    const series = await this.standing.findById(seriesId);
    if (!series || series.playerId !== ctx.currentUser?.id) return;
    const c = await this.catalog.pitchContext(series.pitchId);
    if (!c) return;
    const o = await this.standing.overview(series);
    const kb = new InlineKeyboard();
    if (o.next && series.status === 'ACTIVE') kb.text(t.btnSkipNext, `sb:s:${o.next.id}`).row();
    if (series.status === 'ACTIVE' && series.endsOn)
      kb.text(t.btnExtendMenu, `sb:xe:${series.id}`).row();
    if (series.isLive) {
      const declinable = series.source === 'OWNER' && series.status === 'ACTIVE';
      kb.text(declinable ? t.btnDecline : t.btnCancelSeries, `sb:pc:${series.id}`).row();
    }
    kb.text(t.btnBack, 'sb:mine');
    await showMessage(
      ctx,
      t.details({
        code: series.code,
        venue: c.venue.name,
        pitch: c.pitchName,
        every: this.every(series, c, ctx.lang),
        status: t.status(series.status),
        next: o.next ? formatRange(o.next.range, c.timeZone, ctx.lang) : '—',
        end: series.endsOn ? shortDate(series.endsOn) : t.openEnded,
        skips: o.skips,
        phones: c.venue.phones.map((p) => p.format()).join(', '),
      }),
      kb,
    );
  }

  private async extend(ctx: BotContext, seriesId: string, weeks: number): Promise<void> {
    const t = sm[ctx.lang];
    const series = await this.standing.findById(seriesId);
    if (!series) return void (await ctx.answerCallbackQuery({ text: t.cannot, show_alert: true }));
    const endsOn = weeks > 0 && series.endsOn ? addDays(series.endsOn, 7 * weeks) : null;
    const r = await this.standing.extend(actorOf(ctx), seriesId, endsOn);
    if (!r.ok) return void (await ctx.answerCallbackQuery({ text: t.cannot, show_alert: true }));
    await ctx.answerCallbackQuery();
    const end = endsOn ? shortDate(endsOn) : t.openEnded;
    let text = t.extended(end);
    if (r.value.conflicts.length) text += t.busyDates(r.value.conflicts.map(shortDate).join(', '));
    await showMessage(ctx, text);
    await this.notifyTaken(r.value.rejected, r.value.context);
    const name = ctx.currentUser?.displayName ?? ctx.from?.first_name ?? "O'yinchi";
    await this.toManagers(
      r.value.context,
      ot.extended(
        name,
        r.value.context.venue.name,
        this.every(r.value.series, r.value.context, 'uz'),
        endsOn ? shortDate(endsOn) : 'muddatsiz',
      ),
    );
  }

  // --- Owner oqimi ---

  private async notifyOwnerRequest(
    series: StandingBooking,
    c: PitchContext,
    conflicts: LocalDate[],
    price: Money,
  ): Promise<void> {
    const player = series.playerId ? await this.identity.contactOf(series.playerId) : null;
    let text = ot.newRequest({
      venue: c.venue.name,
      pitch: c.pitchName,
      every: this.every(series, c, 'uz'),
      first: shortDate(series.startsOn),
      end: series.endsOn ? `${shortDate(series.endsOn)} gacha` : 'muddatsiz',
      price: formatSum(price.amount),
      name: player?.displayName ?? '—',
      phone: player?.phone ? PhoneNumber.parse(player.phone).format() : '—',
    });
    if (series.playerId) {
      const r = await this.bookings.reputationOf(series.playerId);
      text += `\n${r.completed + r.noShow + r.lateCancel === 0 ? ownerText.newPlayer : ownerText.reputation({ ...r, unreliable: isUnreliable(r) })}`;
    }
    if (conflicts.length) text += ot.busy(conflicts.map(shortDate).join(', '));
    await this.toManagers(
      c,
      text,
      new InlineKeyboard()
        .text('✅ Tasdiqlash', `sb:c:${series.id}`)
        .text('❌ Rad etish', `sb:r:${series.id}`),
    );
  }

  private async decide(
    ctx: BotContext,
    seriesId: string,
    action: 'confirm' | 'reject',
  ): Promise<void> {
    const actor = actorOf(ctx);
    const by = ctx.from?.first_name ?? '';
    if (action === 'reject') {
      const r = await this.standing.reject(actor, seriesId, null);
      if (!r.ok)
        return void (await ctx.answerCallbackQuery({
          text: decisionError(r.error),
          show_alert: true,
        }));
      await ctx.answerCallbackQuery();
      await appendToMessage(ctx, ot.rejected(by));
      const c = await this.catalog.pitchContext(r.value.pitchId);
      if (c)
        await this.toPlayer(r.value.playerId, (lang) =>
          sm[lang].rejected(c.venue.name, this.every(r.value, c, lang), r.value.note),
        );
      return;
    }
    const r = await this.standing.confirm(actor, seriesId);
    if (!r.ok)
      return void (await ctx.answerCallbackQuery({
        text: decisionError(r.error),
        show_alert: true,
      }));
    await ctx.answerCallbackQuery();
    await appendToMessage(ctx, ot.confirmed(by, r.value.occurrences.length));
    await this.announceActive(r.value, 'confirmed');
  }

  /** Tasdiqlangan yoki Owner ochgan seriya haqida o'yinchiga; rad etilgan so'rovlar egalariga */
  private async announceActive(
    o: SeriesCommitOutcome,
    kind: 'confirmed' | 'opened',
  ): Promise<void> {
    const { series, context: c } = o;
    await this.toPlayer(
      series.playerId,
      (lang) => {
        const t = sm[lang];
        const next =
          o.occurrences
            .slice(0, 3)
            .map((b) => formatRange(b.range, c.timeZone, lang))
            .join(', ') || '—';
        const every = this.every(series, c, lang);
        const base =
          kind === 'confirmed'
            ? t.confirmed({ code: series.code, venue: c.venue.name, every, next })
            : t.openedForYou({
                venue: c.venue.name,
                every,
                next,
                phones: c.venue.phones.map((p) => p.format()).join(', '),
              });
        return o.conflicts.length
          ? base + t.busyDates(o.conflicts.map(shortDate).join(', '))
          : base;
      },
      kind === 'opened'
        ? (lang) => new InlineKeyboard().text(sm[lang].btnDecline, `sb:pc:${series.id}`)
        : undefined,
    );
    await this.notifyTaken(o.rejected, c);
  }

  private async ownerList(ctx: BotContext): Promise<void> {
    const venues = await this.catalog.managedVenues(ctx.currentUser?.id ?? '');
    const list = await this.standing.forVenues(venues.map((v) => v.id));
    if (list.length === 0) return void (await showMessage(ctx, ot.listEmpty));
    const kb = new InlineKeyboard();
    const lines: string[] = [];
    for (const [i, o] of list.entries()) {
      const c = await this.catalog.pitchContext(o.series.pitchId);
      if (!c) continue;
      const p = await this.person(o.series);
      lines.push(
        `${i + 1}. ${ot.line({ pitch: `${c.venue.name} · ${c.pitchName}`, every: this.every(o.series, c, 'uz'), name: p.name, phone: p.phone, pending: o.series.status === 'PENDING' })}`,
      );
      if (o.series.status === 'PENDING')
        kb.text(`✅ ${i + 1}`, `sb:c:${o.series.id}`)
          .text(`❌ ${i + 1}`, `sb:r:${o.series.id}`)
          .row();
      else kb.text(`🔁 ${i + 1}. ${p.name}`, `sb:ov:${o.series.id}`).row();
    }
    await showMessage(ctx, `${ot.listTitle}\n\n${lines.join('\n\n')}`, kb);
  }

  private async ownerDetails(ctx: BotContext, seriesId: string): Promise<void> {
    const series = await this.standing.findById(seriesId);
    const c = series ? await this.managed(ctx, series.pitchId) : null;
    if (!series || !c) return;
    const o = await this.standing.overview(series);
    const p = await this.person(series);
    const kb = new InlineKeyboard();
    if (series.isLive) kb.text(ot.btnCancel, `sb:oc:${series.id}`).row();
    kb.text('⬅️', 'sb:own');
    await showMessage(
      ctx,
      ot.details({
        code: series.code,
        pitch: `${c.venue.name} · ${c.pitchName}`,
        every: this.every(series, c, 'uz'),
        name: p.name,
        phone: p.phone,
        next: o.next ? formatRange(o.next.range, c.timeZone, 'uz') : '—',
        end: series.endsOn ? shortDate(series.endsOn) : 'muddatsiz',
        skips: o.skips,
      }),
      kb,
    );
  }

  private async onCancelReason(ctx: BotContext, seriesId: string, reason: string): Promise<void> {
    ctx.session.awaiting = undefined;
    const r = await this.standing.cancelByOwner(actorOf(ctx), seriesId, reason);
    if (!r.ok) return void (await sendMainMenu(ctx, ot.failed));
    await sendMainMenu(ctx, ot.cancelled);
    const c = await this.catalog.pitchContext(r.value.series.pitchId);
    if (c)
      await this.toPlayer(r.value.series.playerId, (lang) =>
        sm[lang].cancelledByOwner(c.venue.name, this.every(r.value.series, c, lang), reason.trim()),
      );
  }

  /** SB-1b/c: matn — "Ism 901234567" */
  private async onGuest(
    ctx: BotContext,
    data: Record<string, unknown>,
    text: string,
  ): Promise<void> {
    const match = text.trim().match(/^(.+?)(?:\s+(\+?[\d\s()-]{9,}))?$/);
    const name = match?.[1]?.trim() ?? text.trim();
    const digits = match?.[2]?.replace(/\D/g, '') ?? null;
    const r = await this.standing.openByOwner(actorOf(ctx), {
      pitchId: data.pitchId as string,
      start: new Date(Number(data.sec) * 1000),
      hours: Number(data.hours),
      guestName: name,
      guestPhone: digits ? (digits.length === 9 ? `998${digits}` : digits) : null,
      endsOn: null,
    });
    if (!r.ok) {
      if (r.error === 'INVALID_PHONE')
        return void (await ctx.reply(
          ctx.lang === 'ru'
            ? 'Неверный номер телефона. Напишите ещё раз:'
            : "Telefon raqami noto'g'ri. Qayta yozing:",
        ));
      ctx.session.awaiting = undefined;
      return void (await sendMainMenu(ctx, ot.failed));
    }
    ctx.session.awaiting = undefined;
    let reply = ot.opened(
      this.every(r.value.series, r.value.context, 'uz'),
      r.value.occurrences.length,
    );
    if (r.value.conflicts.length) reply += ot.busy(r.value.conflicts.map(shortDate).join(', '));
    if (r.value.forPlayer) reply += ot.forPlayer;
    await sendMainMenu(ctx, reply);
    // O'yinchiga (bo'lsa) va rad etilgan so'rovlar egalariga
    await this.announceActive(r.value, 'opened');
  }

  // --- fon jarayoni xabarlari (BookingSweeper chaqiradi) ---

  /** SB-8: 24 soatlik eslatma — faqat o'yinchiga, "do'stlarga yuborish" tugmasi bilan */
  async sendWeeklyReminder(b: Booking, oldPrice: Money | null): Promise<boolean> {
    const c = await this.catalog.pitchContext(b.pitchId);
    const player = b.playerId ? await this.identity.contactOf(b.playerId) : null;
    if (!c || !player || player.botBlocked) return false;
    const lang = player.language;
    const t = sm[lang];
    const when = formatRange(b.range, c.timeZone, lang);
    let text = t.reminder({
      venue: `${c.venue.name} · ${c.pitchName}`,
      when,
      price: formatSum(b.price.amount),
      landmark: c.venue.landmarkText,
    });
    if (oldPrice) text += t.priceChanged(formatSum(oldPrice.amount), formatSum(b.price.amount));
    const kb = new InlineKeyboard()
      .text(t.btnComing, `sb:y:${b.id}`)
      .text(t.btnSkip, `sb:s:${b.id}`)
      .row()
      .url(
        t.btnShare,
        shareUrl(
          t.shareText({
            venue: `${c.venue.name} · ${c.pitchName}`,
            when,
            landmark: c.venue.landmarkText,
          }),
          c,
        ),
      );
    return this.messenger.send(player.telegramId, text, kb);
  }

  /** SB-9 */
  async sendEndingNotice(series: StandingBooking): Promise<boolean> {
    const c = await this.catalog.pitchContext(series.pitchId);
    if (!c || !series.endsOn) return false;
    const end = series.endsOn;
    await this.toPlayer(
      series.playerId,
      (lang) => sm[lang].endingSoon(c.venue.name, this.every(series, c, lang), shortDate(end)),
      (lang) => extendKeyboard(lang, series.id),
    );
    return true;
  }

  /** EC-SB2: hafta ochilmadi (band yoki yopiq) — faqat o'yinchiga */
  async notifyWeekBusy(series: StandingBooking, date: LocalDate): Promise<void> {
    const c = await this.catalog.pitchContext(series.pitchId);
    if (!c) return;
    await this.toPlayer(series.playerId, (lang) =>
      sm[lang].weekBusy(c.venue.name, `${shortDate(date)}, ${timeSpanOf(series, c)}`),
    );
  }

  /** SB-11: seriya to'xtatildi — o'yinchiga va Owner/Staff'ga (vaqtni boshqaga berishi uchun) */
  async notifyTerminated(o: SeriesReleaseOutcome): Promise<void> {
    const c = await this.catalog.pitchContext(o.series.pitchId);
    if (!c) return;
    const reason = o.series.terminateReason ?? '';
    await this.toPlayer(o.series.playerId, (lang) =>
      sm[lang].terminated(c.venue.name, this.every(o.series, c, lang), sm[lang].reason(reason)),
    );
    const p = await this.person(o.series);
    await this.toManagers(
      c,
      ot.terminated(p.name, c.venue.name, this.every(o.series, c, 'uz'), sm.uz.reason(reason)),
    );
  }

  /** BK-3c: so'rovi seriya haftasiga berilgan o'yinchilarga */
  async notifyTaken(rejected: readonly Booking[], c: PitchContext): Promise<void> {
    for (const b of rejected) {
      await this.toPlayer(b.playerId, (lang) =>
        lang === 'ru'
          ? `😕 ${c.venue.name}, ${formatRange(b.range, c.timeZone, lang)} — это время отдали другому игроку.`
          : `😕 ${c.venue.name}, ${formatRange(b.range, c.timeZone, lang)} — bu vaqt boshqa o'yinchiga berildi.`,
      );
    }
  }

  async notifyExpired(series: StandingBooking): Promise<void> {
    const c = await this.catalog.pitchContext(series.pitchId);
    if (!c) return;
    await this.toPlayer(series.playerId, (lang) =>
      sm[lang].expired(c.venue.name, this.every(series, c, lang)),
    );
  }

  // --- yordamchilar ---

  private every(series: StandingBooking, c: PitchContext, lang: Language): string {
    return sm[lang].every(sm[lang].weekday(series.weekday), timeSpanOf(series, c));
  }

  private async toPlayer(
    playerId: string | null,
    text: (lang: Language) => string,
    keyboard?: (lang: Language) => InlineKeyboard,
  ): Promise<void> {
    if (!playerId) return;
    const player = await this.identity.contactOf(playerId);
    if (!player || player.botBlocked) return;
    await this.messenger.send(
      player.telegramId,
      text(player.language),
      keyboard?.(player.language),
    );
  }

  private async toManagers(c: PitchContext, text: string, kb?: InlineKeyboard): Promise<void> {
    const managers = (
      await Promise.all(
        [c.venue.ownerId, ...c.venue.staffIds].map((id) => this.identity.contactOf(id)),
      )
    ).filter((m) => m !== null);
    for (const m of managers) await this.messenger.send(m.telegramId, text, kb);
  }

  private async person(s: StandingBooking): Promise<{ name: string; phone: string }> {
    if (!s.playerId) return { name: s.guest?.name ?? '—', phone: s.guest?.phone?.format() ?? '—' };
    const c = await this.identity.contactOf(s.playerId);
    return {
      name: c?.displayName ?? '—',
      phone: c?.phone ? PhoneNumber.parse(c.phone).format() : '—',
    };
  }

  private async managed(ctx: BotContext, pitchId: string): Promise<PitchContext | null> {
    const c = await this.catalog.pitchContext(pitchId);
    const me = ctx.currentUser?.id ?? '';
    const allowed =
      c && (c.venue.ownerId === me || c.venue.staffIds.includes(me) || hasRole(ctx, 'ADMIN'));
    return c && allowed ? c : null;
  }

  private async ack(ctx: BotContext, action: () => Promise<void>): Promise<void> {
    await ctx.answerCallbackQuery().catch(() => undefined);
    await action();
  }
}

function extendKeyboard(lang: Language, seriesId: string): InlineKeyboard {
  const t = sm[lang];
  return new InlineKeyboard()
    .text(t.btnExtend(4), `sb:x:${seriesId}:4`)
    .text(t.btnExtend(8), `sb:x:${seriesId}:8`)
    .row()
    .text(t.btnOpenEnded, `sb:x:${seriesId}:0`);
}

function timeSpan(range: TimeRange, timeZone: string): string {
  return `${formatTime(range.start, timeZone)}–${formatTime(range.end, timeZone)}`;
}

function timeSpanOf(series: StandingBooking, c: PitchContext): string {
  return timeSpan(
    TimeRange.of(
      zonedToUtc(series.startsOn, series.hour, c.timeZone),
      zonedToUtc(series.startsOn, series.hour + series.hours, c.timeZone),
    ),
    c.timeZone,
  );
}

function shortDate(date: LocalDate): string {
  const [, m, d] = date.split('-');
  return `${d}.${m}`;
}

/** SB-8: Telegram ulashish oynasi — xarita havolasi bo'lsa u bilan, bo'lmasa faqat matn */
function shareUrl(text: string, c: PitchContext): string {
  const map = c.venue.location
    ? `https://maps.google.com/?q=${c.venue.location.lat},${c.venue.location.lng}`
    : null;
  return map
    ? `https://t.me/share/url?url=${encodeURIComponent(map)}&text=${encodeURIComponent(text)}`
    : `https://t.me/share/url?url=${encodeURIComponent(text)}`;
}

function tooMany(lang: Language): string {
  return lang === 'ru'
    ? 'У вас уже 2 постоянные брони — это максимум.'
    : "Sizda allaqachon 2 ta doimiy bron bor — bu eng ko'pi.";
}

function decisionError(code: string): string {
  switch (code) {
    case 'EXPIRED':
      return ownerText.expired;
    case 'SLOT_TAKEN':
      return ownerText.slotTaken;
    case 'FORBIDDEN':
      return ownerText.forbidden;
    default:
      return ownerText.alreadyHandled;
  }
}

async function appendToMessage(ctx: BotContext, suffix: string): Promise<void> {
  const text = ctx.callbackQuery?.message?.text ?? '';
  await ctx.editMessageText(`${text}${suffix}`).catch(() => undefined);
}
