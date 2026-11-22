import { Injectable } from '@nestjs/common';
import {
  addDays,
  Clock,
  ConcurrencyConflictError,
  err,
  IdGenerator,
  type LocalDate,
  type Money,
  ok,
  PhoneNumber,
  type Result,
  TimeRange,
  weekdayOf,
  zonedParts,
  zonedToUtc,
} from '@polya/shared-kernel';
import { CatalogQueries, type PitchContext } from '../../catalog/index.js';
import { IdentityQueries } from '../../identity/index.js';
import {
  AvailabilityService,
  type BookingPolicy,
  DEFAULT_BOOKING_POLICY,
  type QuoteError,
} from '../../scheduling/index.js';
import { Booking, type BookingId, BookingTransitionError, type Guest } from '../domain/booking.js';
import { BookingStore, SlotTakenError } from '../domain/booking-store.js';
import { isRestricted, REPUTATION_WINDOW_DAYS } from '../domain/reputation.js';
import {
  checkSkip,
  ENDING_NOTICE_DAYS,
  MATERIALIZE_EXTRA_DAYS,
  MAX_PLAYER_STANDING,
  reachedNoShowLimit,
  type SkipCheck,
  StandingBooking,
  type StandingBookingId,
  type StandingStatus,
  StandingTransitionError,
  skipsInWindow,
  type TerminateReason,
  weekOutcome,
} from '../domain/standing-booking.js';
import { StandingBookingStore } from '../domain/standing-booking-store.js';
import { type BookingActor, canManage, MAX_PLAYER_PENDING } from './booking.service.js';

const PENDING_TTL_MS = 60 * 60_000;
const WEEKLY_REMIND_BEFORE_MS = 24 * 3_600_000;
const DAY_MS = 86_400_000;
/** SB-3: hafta bandlovlari uchun tekshiruv — lead time yo'q, ufq oyna bo'yicha, davomiylik Owner'nikidek */
const SERIES_POLICY: BookingPolicy = {
  horizonDays: DEFAULT_BOOKING_POLICY.horizonDays + MATERIALIZE_EXTRA_DAYS,
  minLeadMinutes: 0,
  maxDurationHours: 12,
};
/** SB-1b/c: Owner ochganda birinchi hafta — BK-7 dagi kabi uzoqroq ufq */
const OWNER_FIRST_POLICY: BookingPolicy = {
  horizonDays: 60,
  minLeadMinutes: 0,
  maxDurationHours: 12,
};
const LIVE: StandingStatus[] = ['PENDING', 'ACTIVE'];

export type StandingRequestError =
  | 'PHONE_REQUIRED'
  | 'NOT_AVAILABLE'
  | 'RESTRICTED'
  | 'TOO_MANY_STANDING'
  | 'TOO_MANY_PENDING'
  | 'DUPLICATE'
  | 'PLAYER_OVERLAP'
  | QuoteError;

export type StandingDecisionError =
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'ALREADY_HANDLED'
  | 'EXPIRED'
  | 'SLOT_TAKEN';

export interface StandingRequestOutcome {
  series: StandingBooking;
  context: PitchContext;
  /** Birinchi hafta narxi (har hafta o'sha paytdagi narx — SB-5) */
  price: Money;
  /** SB-4: oynadagi allaqachon band sanalar — ular o'tkazib yuboriladi */
  conflicts: LocalDate[];
}

export interface SeriesCommitOutcome {
  series: StandingBooking;
  context: PitchContext;
  occurrences: Booking[];
  /** BK-3c: rad etilgan so'rovlar — egalariga xabar */
  rejected: Booking[];
  /** SB-4, EC-SB2: band bo'lgani uchun ochilmagan haftalar (neytral) */
  conflicts: LocalDate[];
}

export interface SeriesReleaseOutcome {
  series: StandingBooking;
  released: Booking[];
}

export type SkipOutcome =
  | { kind: 'SKIPPED'; booking: Booking; series: StandingBooking; check: SkipCheck }
  | { kind: 'TERMINATED'; booking: Booking; series: StandingBooking; released: Booking[] };

export interface SeriesOverview {
  series: StandingBooking;
  next: Booking | null;
  /** SB-13: oxirgi 8 haftadagi skiplar */
  skips: number;
}

export interface StandingSweepReport {
  expired: StandingBooking[];
  ended: StandingBooking[];
  terminated: SeriesReleaseOutcome[];
  conflicts: { series: StandingBooking; date: LocalDate }[];
  /** BK-3c: yangi haftaga to'g'ri kelgan so'rovlar (odatda bo'lmaydi — oyna ufqdan uzoqda) */
  rejected: Booking[];
  created: number;
}

/**
 * TZ 4.4.2: doimiy bron. Seriya slot egallamaydi — uning haftalari oddiy CONFIRMED bandlovlar
 * (`seriesId` bilan), shuning uchun double booking kafolati (slot-lock) o'zgarishsiz ishlaydi.
 */
@Injectable()
export class StandingBookingService {
  constructor(
    private readonly store: StandingBookingStore,
    private readonly bookings: BookingStore,
    private readonly catalog: CatalogQueries,
    private readonly availability: AvailabilityService,
    private readonly identity: IdentityQueries,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  /** SB-1a, SB-2, SB-12, EC-SB5 */
  async request(
    actor: BookingActor,
    input: {
      pitchId: string;
      start: Date;
      hours: number;
      endsOn: LocalDate | null;
      /** SB-2: muddat haftalarda (birinchi hafta ham kiradi) — `endsOn` o'rniga */
      weeks?: number;
    },
  ): Promise<Result<StandingRequestOutcome, StandingRequestError>> {
    if (!actor.phone) return err('PHONE_REQUIRED');
    const now = this.clock.now();
    const since = new Date(now.getTime() - REPUTATION_WINDOW_DAYS * DAY_MS);
    if (isRestricted(await this.bookings.reputation(actor.userId, since), now))
      return err('RESTRICTED');
    const context = await this.catalog.pitchContext(input.pitchId);
    if (!context?.venue.isPublic || !context.isBookable) return err('NOT_AVAILABLE');
    const q = await this.availability.quote({
      pitchId: input.pitchId,
      start: input.start,
      hours: input.hours,
      timeZone: context.timeZone,
    });
    if (!q.ok) return err(q.error);
    const { quote } = q;
    const hour = hourOf(quote.range.start, quote.businessDate, context.timeZone);

    if (
      await this.store.findLiveDuplicate(
        actor.userId,
        input.pitchId,
        weekdayOf(quote.businessDate),
        hour,
      )
    )
      return err('DUPLICATE');
    if ((await this.store.countLiveByPlayer(actor.userId)) >= MAX_PLAYER_STANDING)
      return err('TOO_MANY_STANDING');
    const pendingSeries = (await this.store.listByPlayer(actor.userId, ['PENDING'])).length;
    if (
      (await this.bookings.countPlayerPending(actor.userId)) + pendingSeries >=
      MAX_PLAYER_PENDING
    )
      return err('TOO_MANY_PENDING');

    const series = StandingBooking.request({
      id: this.ids.next() as StandingBookingId,
      code: this.code('PS'),
      pitchId: context.pitchId,
      venueId: context.venue.id,
      ownerId: context.venue.ownerId,
      playerId: actor.userId,
      hour,
      hours: input.hours,
      startsOn: quote.businessDate,
      endsOn: input.weeks
        ? addDays(quote.businessDate, 7 * (Math.max(1, input.weeks) - 1))
        : input.endsOn && input.endsOn >= quote.businessDate
          ? input.endsOn
          : null,
      expiresAt: new Date(Math.min(now.getTime() + PENDING_TTL_MS, quote.range.start.getTime())),
      now,
    });
    const conflicts: LocalDate[] = [];
    for (const date of series.datesBetween(series.startsOn, this.windowEnd(context.timeZone))) {
      const range = this.rangeOf(series, date, context.timeZone);
      // EC-SB5, EC-B6: o'yinchining o'zi shu vaqtga boshqa joyda bandlangan
      if ((await this.bookings.findPlayerActiveOverlapping(actor.userId, range)).length > 0)
        return err('PLAYER_OVERLAP');
      if (date === series.startsOn) continue;
      const check = await this.quoteWeek(series, date, context);
      if (!check.ok) conflicts.push(date);
    }
    await this.store.save(series);
    return ok({ series, context, price: quote.total, conflicts });
  }

  /** SB-4: bir marta tasdiqlash — oynadagi barcha haftalar bitta tranzaksiyada */
  async confirm(
    actor: BookingActor,
    seriesId: string,
  ): Promise<Result<SeriesCommitOutcome, StandingDecisionError>> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const loaded = await this.loadForOwner(actor, seriesId);
      if (!loaded.ok) return loaded;
      const { series, context } = loaded.value;
      const now = this.clock.now();
      if (series.status !== 'PENDING') return err('ALREADY_HANDLED');
      if (series.isExpiredAt(now)) {
        series.expire(now);
        await this.store.save(series).catch(() => undefined);
        return err('EXPIRED');
      }
      const until = this.windowEnd(context.timeZone);
      const plan = await this.plan(series, series.pendingDates(until), context, actor.userId);
      series.confirm(actor.userId, now);
      series.advance(until, now);
      try {
        await this.bookings.commitSeries(series, plan.occurrences, plan.rejected);
        return ok({ series, context, ...plan });
      } catch (error) {
        // Reja tuzilgandan keyin biror hafta band bo'ldi — qayta reja (u endi to'qnashuv bo'ladi)
        if (error instanceof SlotTakenError && attempt === 0) continue;
        if (error instanceof SlotTakenError) return err('SLOT_TAKEN');
        if (error instanceof ConcurrencyConflictError) {
          if (attempt === 0) continue;
          return err('ALREADY_HANDLED');
        }
        throw error;
      }
    }
    return err('ALREADY_HANDLED');
  }

  async reject(
    actor: BookingActor,
    seriesId: string,
    note: string | null,
  ): Promise<Result<StandingBooking, StandingDecisionError>> {
    const loaded = await this.loadForOwner(actor, seriesId);
    if (!loaded.ok) return loaded;
    const { series } = loaded.value;
    try {
      series.reject(actor.userId, note, this.clock.now());
      await this.store.save(series);
    } catch (error) {
      if (error instanceof StandingTransitionError || error instanceof ConcurrencyConflictError)
        return err('ALREADY_HANDLED');
      throw error;
    }
    return ok(series);
  }

  /**
   * SB-1b/c: Owner o'zi ochadi. Telefon ro'yxatdan o'tgan o'yinchiniki bo'lsa — uning seriyasi
   * (o'yinchi rad eta oladi), aks holda mehmon seriyasi. Darhol ACTIVE.
   */
  async openByOwner(
    actor: BookingActor,
    input: {
      pitchId: string;
      start: Date;
      hours: number;
      guestName: string;
      guestPhone: string | null;
      endsOn: LocalDate | null;
    },
  ): Promise<
    Result<
      SeriesCommitOutcome & { forPlayer: boolean },
      'FORBIDDEN' | 'NOT_FOUND' | 'SLOT_TAKEN' | 'INVALID_PHONE' | 'INVALID_NAME' | QuoteError
    >
  > {
    const context = await this.catalog.pitchContext(input.pitchId);
    if (!context) return err('NOT_FOUND');
    if (!canManage(actor, context)) return err('FORBIDDEN');
    const q = await this.availability.quote({
      pitchId: input.pitchId,
      start: input.start,
      hours: input.hours,
      timeZone: context.timeZone,
      policy: OWNER_FIRST_POLICY,
    });
    if (!q.ok) return err(q.error === 'BOOKED' ? 'SLOT_TAKEN' : q.error);
    let phone: PhoneNumber | null = null;
    if (input.guestPhone) {
      try {
        phone = PhoneNumber.parse(input.guestPhone);
      } catch {
        return err('INVALID_PHONE');
      }
    }
    const name = input.guestName.trim();
    if ([...name].length < 1 || [...name].length > 60) return err('INVALID_NAME');
    const player = phone ? await this.identity.findByRef(phone.value) : null;
    const playerId = player && player.id !== actor.userId ? player.id : null;
    const guest: Guest = { name, phone };

    for (let attempt = 0; attempt < 2; attempt++) {
      const now = this.clock.now();
      const series = StandingBooking.openByOwner({
        id: this.ids.next() as StandingBookingId,
        code: this.code('PS'),
        pitchId: context.pitchId,
        venueId: context.venue.id,
        ownerId: context.venue.ownerId,
        createdBy: actor.userId,
        playerId,
        guest,
        hour: hourOf(q.quote.range.start, q.quote.businessDate, context.timeZone),
        hours: input.hours,
        startsOn: q.quote.businessDate,
        endsOn: input.endsOn && input.endsOn >= q.quote.businessDate ? input.endsOn : null,
        now,
      });
      const until = this.windowEnd(context.timeZone);
      const plan = await this.plan(series, series.pendingDates(until), context, actor.userId);
      if (plan.occurrences.length === 0 && series.startsOn <= until) return err('SLOT_TAKEN');
      series.advance(until, now);
      try {
        await this.bookings.commitSeries(series, plan.occurrences, plan.rejected);
        return ok({ series, context, ...plan, forPlayer: playerId !== null });
      } catch (error) {
        if (
          (error instanceof SlotTakenError || error instanceof ConcurrencyConflictError) &&
          attempt === 0
        )
          continue;
        if (error instanceof SlotTakenError || error instanceof ConcurrencyConflictError)
          return err('SLOT_TAKEN');
        throw error;
      }
    }
    return err('SLOT_TAKEN');
  }

  /**
   * SB-10: o'yinchi butun seriyani bekor qiladi (kelgusi haftalar — 3 soatdan kam qolgani kech).
   * EC-SB10: Owner ochgan seriyani hali o'ynalmasdan rad etish reputatsiyaga ta'sir qilmaydi.
   */
  async cancelByPlayer(
    actor: BookingActor,
    seriesId: string,
  ): Promise<Result<SeriesReleaseOutcome, 'NOT_FOUND' | 'ALREADY_HANDLED'>> {
    const series = await this.store.findById(seriesId as StandingBookingId);
    if (!series || series.playerId !== actor.userId) return err('NOT_FOUND');
    const now = this.clock.now();
    try {
      if (series.status === 'PENDING') {
        series.cancelByPlayer(actor.userId, now);
        await this.store.save(series);
        return ok({ series, released: [] });
      }
      const weeks = await this.bookings.listBySeries(series.id);
      const declined =
        series.source === 'OWNER' &&
        !weeks.some((b) => b.status === 'COMPLETED' || b.status === 'NO_SHOW');
      const released = futureWeeks(weeks, now);
      for (const b of released) {
        if (declined) b.cancelBySystem('PLAYER_BLOCKED', 'declined', now);
        else b.cancelByPlayer(actor.userId, now);
      }
      series.cancelByPlayer(actor.userId, now);
      await this.bookings.commitSeriesRelease(series, released);
      return ok({ series, released });
    } catch (error) {
      if (isTransition(error)) return err('ALREADY_HANDLED');
      throw error;
    }
  }

  /** SB-10: Owner seriyani faqat sabab bilan bekor qiladi */
  async cancelByOwner(
    actor: BookingActor,
    seriesId: string,
    note: string,
  ): Promise<Result<SeriesReleaseOutcome, StandingDecisionError>> {
    const loaded = await this.loadForOwner(actor, seriesId);
    if (!loaded.ok) return loaded;
    const { series } = loaded.value;
    const now = this.clock.now();
    try {
      const released = futureWeeks(await this.bookings.listBySeries(series.id), now);
      for (const b of released) b.cancelByOwner(actor.userId, note, now);
      series.cancelByOwner(actor.userId, note, now);
      await this.bookings.commitSeriesRelease(series, released);
      return ok({ series, released });
    } catch (error) {
      if (isTransition(error)) return err('ALREADY_HANDLED');
      throw error;
    }
  }

  /**
   * SB-6: bitta haftani o'tkazish. Chegaradan oshsa — `confirmEnd`siz WOULD_END_SERIES
   * (o'yinchiga ogohlantirish), tasdiq bilan seriya TERMINATED(SKIP_LIMIT).
   */
  async skipWeek(
    actor: BookingActor,
    bookingId: string,
    confirmEnd = false,
  ): Promise<Result<SkipOutcome, 'NOT_FOUND' | 'ALREADY_HANDLED' | 'WOULD_END_SERIES'>> {
    const booking = await this.bookings.findById(bookingId as BookingId);
    if (!booking?.seriesId || booking.playerId !== actor.userId) return err('NOT_FOUND');
    const series = await this.store.findById(booking.seriesId as StandingBookingId);
    if (!series) return err('NOT_FOUND');
    const now = this.clock.now();
    if (booking.status !== 'CONFIRMED' || booking.range.start <= now) return err('ALREADY_HANDLED');
    const weeks = await this.bookings.listBySeries(series.id);
    const check = checkSkip(
      weeks.filter((b) => b.id !== booking.id).map(weekOutcome),
      booking.businessDate,
    );
    try {
      if (check.allowed || series.status !== 'ACTIVE') {
        booking.cancelByPlayer(actor.userId, now, { skip: true });
        await this.bookings.commitRelease(booking);
        return ok({ kind: 'SKIPPED', booking, series, check });
      }
      if (!confirmEnd) return err('WOULD_END_SERIES');
      booking.cancelByPlayer(actor.userId, now, { skip: true });
      const others = futureWeeks(weeks, now).filter((b) => b.id !== booking.id);
      for (const b of others) b.cancelBySystem('PLAYER_BLOCKED', 'SKIP_LIMIT', now);
      series.terminate('SKIP_LIMIT', now);
      const released = [booking, ...others];
      await this.bookings.commitSeriesRelease(series, released);
      return ok({ kind: 'TERMINATED', booking, series, released });
    } catch (error) {
      if (isTransition(error)) return err('ALREADY_HANDLED');
      throw error;
    }
  }

  /** SB-6: ogohlantirish matni uchun — shu haftani o'tkazsa hisoblagichlar qanday bo'ladi */
  async skipPreview(actor: BookingActor, bookingId: string): Promise<SkipCheck | null> {
    const booking = await this.bookings.findById(bookingId as BookingId);
    if (!booking?.seriesId || booking.playerId !== actor.userId) return null;
    const weeks = await this.bookings.listBySeries(booking.seriesId);
    return checkSkip(
      weeks.filter((b) => b.id !== booking.id).map(weekOutcome),
      booking.businessDate,
    );
  }

  /** SB-9: tugash sanasini surish yoki muddatsiz qilish; yangi haftalar darhol ochiladi */
  async extend(
    actor: BookingActor,
    seriesId: string,
    endsOn: LocalDate | null,
  ): Promise<
    Result<
      {
        series: StandingBooking;
        conflicts: LocalDate[];
        /** BK-3c: yangi haftalar ufq ichida bo'lsa — rad etilgan so'rovlar */
        rejected: Booking[];
        context: PitchContext;
      },
      'NOT_FOUND' | 'ALREADY_HANDLED' | 'INVALID'
    >
  > {
    const series = await this.store.findById(seriesId as StandingBookingId);
    const context = series ? await this.catalog.pitchContext(series.pitchId) : null;
    if (!series || !context) return err('NOT_FOUND');
    if (series.playerId !== actor.userId && !canManage(actor, context)) return err('NOT_FOUND');
    try {
      series.extend(endsOn, actor.userId, this.clock.now());
      await this.store.save(series);
    } catch (error) {
      if (error instanceof StandingTransitionError || error instanceof ConcurrencyConflictError)
        return err('ALREADY_HANDLED');
      if (error instanceof Error && 'code' in error && error.code === 'INVALID_STANDING')
        return err('INVALID');
      throw error;
    }
    const { conflicts, rejected } = await this.materializeOne(series, context);
    return ok({ series, conflicts, rejected, context });
  }

  /** SB-11: Owner NO_SHOW belgilagach — seriyada chegaraga yetdimi */
  async afterNoShow(bookingId: string): Promise<SeriesReleaseOutcome | null> {
    const booking = await this.bookings.findById(bookingId as BookingId);
    if (booking?.status !== 'NO_SHOW' || !booking.seriesId) return null;
    const series = await this.store.findById(booking.seriesId as StandingBookingId);
    const context = series ? await this.catalog.pitchContext(series.pitchId) : null;
    if (series?.status !== 'ACTIVE' || !context) return null;
    const weeks = (await this.bookings.listBySeries(series.id)).map(weekOutcome);
    if (!reachedNoShowLimit(weeks, this.today(context.timeZone))) return null;
    return this.terminate(series, 'NO_SHOW_LIMIT');
  }

  /**
   * Fon jarayoni: muddati o'tgan so'rovlar, tugagan seriyalar, to'xtatilgan o'yinchilar va
   * oynani oldinga surish (SB-3). Idempotent: `seriesId+businessDate` unique, optimistic versiya.
   */
  async sweep(limit = 200): Promise<StandingSweepReport> {
    const now = this.clock.now();
    const report: StandingSweepReport = {
      expired: [],
      ended: [],
      terminated: [],
      conflicts: [],
      rejected: [],
      created: 0,
    };
    for (const s of await this.store.findDueForExpiry(now, limit)) {
      try {
        s.expire(now);
        await this.store.save(s);
        report.expired.push(s);
      } catch (error) {
        if (!isTransition(error)) throw error;
      }
    }
    const utcToday = zonedParts(now, 'UTC').date;
    for (const s of await this.store.findEndingBy(utcToday, limit)) {
      const context = await this.catalog.pitchContext(s.pitchId);
      const today = this.today(context?.timeZone ?? 'UTC');
      if (!s.endsOn || s.endsOn >= today) continue;
      try {
        s.end(today, now);
        await this.store.save(s);
        report.ended.push(s);
      } catch (error) {
        if (!isTransition(error)) throw error;
      }
    }
    // UTC bo'yicha oyna oxiri: shahar vaqti oldinda bo'lsa, surish bir necha soat kechikadi (+7 kun zaxira bor)
    const horizon = addDays(utcToday, SERIES_POLICY.horizonDays - 1);
    for (const s of await this.store.findNeedingWindow(horizon, limit)) {
      const context = await this.catalog.pitchContext(s.pitchId);
      if (!context) continue;
      if (s.playerId) {
        const since = new Date(now.getTime() - REPUTATION_WINDOW_DAYS * DAY_MS);
        if (isRestricted(await this.bookings.reputation(s.playerId, since), now)) {
          const t = await this.terminate(s, 'PLAYER_SUSPENDED');
          if (t) report.terminated.push(t);
          continue;
        }
      }
      const before = (await this.bookings.listBySeries(s.id)).length;
      const m = await this.materializeOne(s, context);
      for (const date of m.conflicts) report.conflicts.push({ series: s, date });
      report.rejected.push(...m.rejected);
      report.created += (await this.bookings.listBySeries(s.id)).length - before;
    }
    return report;
  }

  /**
   * SB-8: o'yindan 24 soat oldin o'yinchiga (bir marta). SB-5: narx shu paytdagi narxga yangilanadi.
   * Hafta 24 soatdan kam vaqt oldin ochilgan bo'lsa (o'yinchi hozirgina tasdiqlatgan) — eslatma yo'q.
   */
  async dueWeeklyReminders(limit = 200): Promise<{ booking: Booking; oldPrice: Money | null }[]> {
    const now = this.clock.now();
    const claimed = await this.bookings.claimForNotification(
      'weeklyRemindedAt',
      {
        status: 'CONFIRMED',
        source: 'BOT',
        series: true,
        startBetween: [now, new Date(now.getTime() + WEEKLY_REMIND_BEFORE_MS)],
      },
      now,
      limit,
    );
    const due: { booking: Booking; oldPrice: Money | null }[] = [];
    for (const b of claimed) {
      if (b.createdAt.getTime() > b.range.start.getTime() - WEEKLY_REMIND_BEFORE_MS) continue;
      const context = await this.catalog.pitchContext(b.pitchId);
      let oldPrice: Money | null = null;
      if (context) {
        const price = await this.availability.currentPrice({
          pitchId: b.pitchId,
          start: b.range.start,
          hours: b.range.durationMinutes / 60,
          timeZone: context.timeZone,
        });
        const before = b.price;
        if (price && b.reprice(price, now)) {
          try {
            await this.bookings.save(b);
            oldPrice = before;
          } catch (error) {
            if (!(error instanceof ConcurrencyConflictError)) throw error;
            continue; // shu payt bekor qilingan — eslatma kerak emas
          }
        }
      }
      due.push({ booking: b, oldPrice });
    }
    return due;
  }

  /** SB-9: tugashga 7 kun qolganda "uzaytirish" taklifi — har bir tugash sanasi uchun bir marta */
  async dueEndingNotices(limit = 200): Promise<StandingBooking[]> {
    const now = this.clock.now();
    const due: StandingBooking[] = [];
    const by = addDays(zonedParts(now, 'UTC').date, ENDING_NOTICE_DAYS + 1);
    for (const s of await this.store.findEndingBy(by, limit)) {
      if (!s.playerId || !s.endsOn) continue;
      const context = await this.catalog.pitchContext(s.pitchId);
      const today = this.today(context?.timeZone ?? 'UTC');
      if (s.endsOn < today || s.endsOn > addDays(today, ENDING_NOTICE_DAYS)) continue;
      if (!s.markEndingNotice(now)) continue;
      try {
        await this.store.save(s);
        due.push(s);
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError)) throw error;
      }
    }
    return due;
  }

  // --- ko'rinishlar (SB-13) ---

  async findById(seriesId: string): Promise<StandingBooking | null> {
    return this.store.findById(seriesId as StandingBookingId);
  }

  async mine(playerId: string): Promise<SeriesOverview[]> {
    return this.overviews(await this.store.listByPlayer(playerId, LIVE));
  }

  async forVenues(venueIds: readonly string[]): Promise<SeriesOverview[]> {
    return this.overviews(await this.store.listByVenues(venueIds, LIVE));
  }

  async overview(series: StandingBooking): Promise<SeriesOverview> {
    const [first] = await this.overviews([series]);
    return first as SeriesOverview;
  }

  // --- yordamchilar ---

  private async overviews(list: StandingBooking[]): Promise<SeriesOverview[]> {
    const now = this.clock.now();
    const result: SeriesOverview[] = [];
    for (const series of list) {
      const weeks = await this.bookings.listBySeries(series.id);
      const context = await this.catalog.pitchContext(series.pitchId);
      result.push({
        series,
        next: weeks.find((b) => b.status === 'CONFIRMED' && b.range.end > now) ?? null,
        skips: skipsInWindow(weeks.map(weekOutcome), this.today(context?.timeZone ?? 'UTC')),
      });
    }
    return result;
  }

  /** SB-3: bitta seriyaning oynasini surish. Har bir hafta alohida — bittasi band bo'lsa, qolgani ochiladi. */
  private async materializeOne(
    series: StandingBooking,
    context: PitchContext,
  ): Promise<{ conflicts: LocalDate[]; rejected: Booking[] }> {
    const rejected: Booking[] = [];
    if (series.status !== 'ACTIVE') return { conflicts: [], rejected };
    const until = this.windowEnd(context.timeZone);
    const existing = new Set(
      (await this.bookings.listBySeries(series.id)).map((b) => b.businessDate),
    );
    const conflicts: LocalDate[] = [];
    for (const date of series.pendingDates(until)) {
      if (existing.has(date)) continue;
      const plan = await this.plan(series, [date], context, series.confirmedBy ?? series.ownerId);
      conflicts.push(...plan.conflicts);
      if (plan.occurrences.length === 0) continue;
      series.advance(date, this.clock.now());
      try {
        await this.bookings.commitSeries(series, plan.occurrences, plan.rejected);
        rejected.push(...plan.rejected);
      } catch (error) {
        if (error instanceof SlotTakenError) {
          conflicts.push(date);
          continue;
        }
        // boshqa jarayon surmoqda
        if (error instanceof ConcurrencyConflictError) return { conflicts, rejected };
        throw error;
      }
    }
    series.advance(until, this.clock.now());
    try {
      await this.store.save(series);
    } catch (error) {
      if (!(error instanceof ConcurrencyConflictError)) throw error;
    }
    return { conflicts, rejected };
  }

  /** Sanalar bo'yicha hafta bandlovlari rejasi: bo'sh bo'lsa — bandlov, aks holda to'qnashuv */
  private async plan(
    series: StandingBooking,
    dates: readonly LocalDate[],
    context: PitchContext,
    confirmedBy: string,
  ): Promise<{ occurrences: Booking[]; rejected: Booking[]; conflicts: LocalDate[] }> {
    const now = this.clock.now();
    const occurrences: Booking[] = [];
    const rejected = new Map<string, Booking>();
    const conflicts: LocalDate[] = [];
    for (const date of dates) {
      const range = this.rangeOf(series, date, context.timeZone);
      if (range.start <= now) continue;
      const q = await this.quoteWeek(series, date, context);
      const overlap =
        series.playerId !== null &&
        (await this.bookings.findPlayerActiveOverlapping(series.playerId, range)).some(
          // Shu maydondagi o'z so'rovi rad etiladi (pastda); boshqa joydagi faol bandlov — to'qnashuv
          (b) =>
            b.seriesId !== series.id && (b.status === 'CONFIRMED' || b.pitchId !== series.pitchId),
        );
      if (!q.ok || overlap) {
        conflicts.push(date);
        continue;
      }
      occurrences.push(
        Booking.occurrence({
          id: this.ids.next() as BookingId,
          code: this.code('PT'),
          seriesId: series.id,
          pitchId: series.pitchId,
          venueId: series.venueId,
          ownerId: series.ownerId,
          playerId: series.playerId,
          guest: series.guest,
          confirmedBy,
          range,
          businessDate: date,
          price: q.price,
          now,
        }),
      );
      for (const p of await this.bookings.findActiveOverlapping(series.pitchId, range)) {
        if (p.status !== 'PENDING' || rejected.has(p.id)) continue;
        p.rejectAsTaken(now);
        rejected.set(p.id, p);
      }
    }
    return { occurrences, rejected: [...rejected.values()], conflicts };
  }

  private async quoteWeek(
    series: StandingBooking,
    date: LocalDate,
    context: PitchContext,
  ): Promise<{ ok: true; price: Money } | { ok: false }> {
    const q = await this.availability.quote({
      pitchId: series.pitchId,
      start: zonedToUtc(date, series.hour, context.timeZone),
      hours: series.hours,
      timeZone: context.timeZone,
      policy: SERIES_POLICY,
    });
    return q.ok ? { ok: true, price: q.quote.total } : { ok: false };
  }

  private async terminate(
    series: StandingBooking,
    reason: TerminateReason,
  ): Promise<SeriesReleaseOutcome | null> {
    const now = this.clock.now();
    try {
      const released = futureWeeks(await this.bookings.listBySeries(series.id), now);
      for (const b of released) b.cancelBySystem('PLAYER_BLOCKED', reason, now);
      series.terminate(reason, now);
      await this.bookings.commitSeriesRelease(series, released);
      return { series, released };
    } catch (error) {
      if (isTransition(error)) return null;
      throw error;
    }
  }

  private async loadForOwner(
    actor: BookingActor,
    seriesId: string,
  ): Promise<
    Result<{ series: StandingBooking; context: PitchContext }, 'NOT_FOUND' | 'FORBIDDEN'>
  > {
    const series = await this.store.findById(seriesId as StandingBookingId);
    if (!series) return err('NOT_FOUND');
    const context = await this.catalog.pitchContext(series.pitchId);
    if (!context) return err('NOT_FOUND');
    if (!canManage(actor, context)) return err('FORBIDDEN');
    return ok({ series, context });
  }

  private rangeOf(series: StandingBooking, date: LocalDate, timeZone: string): TimeRange {
    return TimeRange.of(
      zonedToUtc(date, series.hour, timeZone),
      zonedToUtc(date, series.hour + series.hours, timeZone),
    );
  }

  private today(timeZone: string): LocalDate {
    return zonedParts(this.clock.now(), timeZone).date;
  }

  /** SB-3: oyna oxiri — bandlash ufqi + 7 kun */
  private windowEnd(timeZone: string): LocalDate {
    return addDays(this.today(timeZone), SERIES_POLICY.horizonDays - 1);
  }

  private code(prefix: 'PT' | 'PS'): string {
    const id = this.ids.next();
    return `${prefix}-${BigInt(`0x${id.slice(-10)}`)
      .toString(36)
      .toUpperCase()
      .padStart(7, '0')
      .slice(-7)}`;
  }
}

function futureWeeks(weeks: readonly Booking[], now: Date): Booking[] {
  return weeks.filter((b) => b.status === 'CONFIRMED' && b.range.start > now);
}

function isTransition(error: unknown): boolean {
  return (
    error instanceof StandingTransitionError ||
    error instanceof BookingTransitionError ||
    error instanceof ConcurrencyConflictError
  );
}

/** Biznes kunidagi soat (yarim tundan keyingi slot — 24+, EC-S1) */
function hourOf(start: Date, businessDate: LocalDate, timeZone: string): number {
  return Math.round(
    (start.getTime() - zonedToUtc(businessDate, 0, timeZone).getTime()) / 3_600_000,
  );
}
