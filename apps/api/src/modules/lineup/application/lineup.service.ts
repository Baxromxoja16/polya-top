import { Injectable } from '@nestjs/common';
import {
  addDays,
  Clock,
  ConcurrencyConflictError,
  err,
  IdGenerator,
  ok,
  type Result,
  zonedParts,
  zonedToUtc,
} from '@polya/shared-kernel';
import { type Booking, BookingQueries, BookingService } from '../../booking/index.js';
import { CatalogQueries, type PitchContext } from '../../catalog/index.js';
import { needsModeration } from '../../reviews/index.js';
import {
  type CancelReason,
  CUTOFF_MINUTES,
  InvalidLineupError,
  type JoinRequest,
  Lineup,
  type LineupDetails,
  type LineupId,
  type LineupRule,
  LineupRuleError,
} from '../domain/lineup.js';
import { DuplicateLineupError, LineupStore } from '../domain/lineup-store.js';

export interface LineupActor {
  userId: string;
  roles: readonly string[];
  phone: string | null;
}

/** LU-1: bitta o'yinchida ko'pi bilan 2 ta faol e'lon */
export const MAX_OPEN_PER_AUTHOR = 2;
/** LU-5: bir vaqtda ko'pi bilan 3 ta kutilayotgan so'rov */
export const MAX_PENDING_PER_USER = 3;

const CUTOFF_MS = CUTOFF_MINUTES * 60_000;
/** Parallel o'zgarishda (EC-L1) qayta o'qib urinish */
const RETRIES = 5;
/** LU-8: shuncha javobsiz turgan so'rov uchun e'lon egasiga eslatma */
const REMIND_AFTER_MS = 2 * 3_600_000;

export interface LineupStats {
  lineups: number;
  requests: number;
  accepted: number;
  /** Kerakli odam to'liq yig'ilgan e'lonlar ulushi, % */
  filledPct: number;
}

export type OpenError =
  | 'NOT_ELIGIBLE'
  | 'TOO_LATE'
  | 'TOO_MANY_OPEN'
  | 'ALREADY_OPEN'
  | 'INVALID_NOTE'
  | 'INVALID';

export type JoinError =
  | 'PHONE_REQUIRED'
  | 'RESTRICTED'
  | 'NOT_FOUND'
  | 'PLAYER_OVERLAP'
  | 'TOO_MANY_PENDING'
  | 'INVALID'
  | ChangeError;

export type ChangeError = 'NOT_FOUND' | 'FORBIDDEN' | 'INVALID' | 'INVALID_NOTE' | LineupRule;

export interface OpenInput extends Partial<LineupDetails> {
  bookingId: string;
  needed: number;
}

/** Bandlov + stadion: e'lon berish mumkin bo'lgan bandlovlar ro'yxati uchun */
export interface EligibleBooking {
  booking: Booking;
  context: PitchContext;
}

/** O'zgarish natijasi: `changed` — xabar yuborilishi kerak bo'lgan so'rovlar */
export interface LineupChange {
  lineup: Lineup;
  changed: JoinRequest[];
}

export type FeedRange = 'TODAY' | 'TOMORROW' | 'ALL';

/** TZ 4.10: "O'yinchi qidiryapmiz" use case'lari (bot va REST uchun umumiy). */
@Injectable()
export class LineupService {
  constructor(
    private readonly store: LineupStore,
    private readonly bookingQueries: BookingQueries,
    private readonly bookings: BookingService,
    private readonly catalog: CatalogQueries,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  /** LU-1, LU-2: o'yinchining e'lon berish mumkin bo'lgan bandlovlari */
  async eligibleBookings(actor: LineupActor): Promise<EligibleBooking[]> {
    const deadline = this.clock.now().getTime() + CUTOFF_MS;
    const upcoming = (await this.bookingQueries.playerUpcoming(actor.userId)).filter(
      (b) => b.status === 'CONFIRMED' && b.range.start.getTime() > deadline,
    );
    const result: EligibleBooking[] = [];
    for (const booking of upcoming) {
      if (await this.store.findActiveByBooking(booking.id)) continue;
      const context = await this.catalog.pitchContext(booking.pitchId);
      if (context) result.push({ booking, context });
    }
    return result;
  }

  /** LU-1, LU-3, EC-L17 */
  async open(actor: LineupActor, input: OpenInput): Promise<Result<Lineup, OpenError>> {
    const booking = await this.bookingQueries.byId(input.bookingId);
    if (!booking || booking.playerId !== actor.userId || booking.status !== 'CONFIRMED')
      return err('NOT_ELIGIBLE');
    const context = await this.catalog.pitchContext(booking.pitchId);
    if (!context) return err('NOT_ELIGIBLE');
    if (input.note && needsModeration(input.note)) return err('INVALID_NOTE');
    if (await this.store.findActiveByBooking(booking.id)) return err('ALREADY_OPEN');
    if ((await this.store.listActiveByAuthor(actor.userId)).length >= MAX_OPEN_PER_AUTHOR)
      return err('TOO_MANY_OPEN');

    let lineup: Lineup;
    try {
      lineup = Lineup.open({
        id: this.ids.next() as LineupId,
        code: this.code(),
        bookingId: booking.id,
        authorId: actor.userId,
        cityId: context.venue.cityId,
        venueId: context.venue.id,
        pitchId: booking.pitchId,
        range: booking.range,
        businessDate: booking.businessDate,
        needed: input.needed,
        details: { level: input.level, costPerPerson: input.costPerPerson, note: input.note },
        now: this.clock.now(),
      });
    } catch (error) {
      if (error instanceof LineupRuleError) return err('TOO_LATE');
      if (error instanceof InvalidLineupError) return err('INVALID');
      throw error;
    }
    try {
      await this.store.save(lineup);
    } catch (error) {
      if (error instanceof DuplicateLineupError) return err('ALREADY_OPEN');
      throw error;
    }
    return ok(lineup);
  }

  /** LU-4: shahardagi OCHIQ e'lonlar (qo'shilish muddati o'tmagan), boshlanish vaqti bo'yicha */
  async feed(
    viewer: { userId: string | null; cityId: string; timeZone: string },
    range: FeedRange,
    page: { limit: number; offset: number },
  ): Promise<{ items: Lineup[]; total: number }> {
    const now = this.clock.now();
    const cutoff = new Date(now.getTime() + CUTOFF_MS);
    const day = range === 'ALL' ? null : dayBounds(now, viewer.timeZone, range === 'TODAY' ? 0 : 1);
    const query = {
      cityId: viewer.cityId,
      // `$gt`: kun boshidagi 00:00 o'yini ham kirsin
      startAfter: day && day.from > cutoff ? new Date(day.from.getTime() - 1) : cutoff,
      ...(day ? { startBefore: day.to } : {}),
      ...(viewer.userId ? { excludeAuthor: viewer.userId } : {}),
    };
    const [items, total] = await Promise.all([
      this.store.feed({ ...query, ...page }),
      this.store.countFeed(query),
    ]);
    return { items, total };
  }

  byId(id: string): Promise<Lineup | null> {
    return this.store.findById(id as LineupId);
  }

  byCode(code: string): Promise<Lineup | null> {
    return this.store.findByCode(code);
  }

  /** "Mening e'lonlarim": o'zim bergan va qatnashayotgan faol e'lonlar */
  async mine(userId: string): Promise<{ authored: Lineup[]; joined: Lineup[] }> {
    const [authored, joined] = await Promise.all([
      this.store.listActiveByAuthor(userId),
      this.store.listActiveByParticipant(userId),
    ]);
    return { authored, joined };
  }

  /** LU-5, EC-L5, EC-L7, EC-L12, EC-L13 */
  async requestJoin(
    actor: LineupActor,
    lineupId: string,
    size: number,
  ): Promise<Result<{ lineup: Lineup; request: JoinRequest }, JoinError>> {
    if (!actor.phone) return err('PHONE_REQUIRED');
    const lineup = await this.store.findById(lineupId as LineupId);
    if (!lineup) return err('NOT_FOUND');
    if (lineup.authorId !== actor.userId && !lineup.activeRequestOf(actor.userId)) {
      const restricted = await this.bookings.isRestricted(actor.userId);
      if (restricted) return err('RESTRICTED');
      if (await this.hasOverlap(actor.userId, lineup)) return err('PLAYER_OVERLAP');
      if ((await this.store.countPendingOf(actor.userId)) >= MAX_PENDING_PER_USER)
        return err('TOO_MANY_PENDING');
    }
    const r = await this.mutate(lineupId, (l, now) => [l.requestJoin(actor.userId, size, now)]);
    if (!r.ok) return r;
    const request = r.value.changed[0] as JoinRequest;
    return ok({ lineup: r.value.lineup, request });
  }

  /** LU-7, EC-L1: faqat e'lon egasi */
  accept(
    actor: LineupActor,
    lineupId: string,
    userId: string,
  ): Promise<Result<LineupChange & { accepted: boolean }, ChangeError>> {
    let accepted = false;
    return this.mutate(
      lineupId,
      (l, now) => {
        const r = l.accept(userId, now);
        accepted = r.accepted;
        return r.changed;
      },
      (l) => l.authorId === actor.userId,
    ).then((r) => (r.ok ? ok({ ...r.value, accepted }) : r));
  }

  /** LU-7 */
  decline(actor: LineupActor, lineupId: string, userId: string) {
    return this.mutate(
      lineupId,
      (l, now) => [l.decline(userId, now)],
      (l) => l.authorId === actor.userId,
    );
  }

  /** LU-9: egasi chiqaradi */
  remove(actor: LineupActor, lineupId: string, userId: string) {
    return this.mutate(
      lineupId,
      (l, now) => [l.remove(userId, now)],
      (l) => l.authorId === actor.userId,
    );
  }

  /** LU-8: qo'shiluvchi so'rovini qaytarib oladi */
  withdraw(actor: LineupActor, lineupId: string) {
    return this.mutate(lineupId, (l, now) => [l.withdraw(actor.userId, now)]);
  }

  /** LU-9: qabul qilingan o'yinchi chiqadi */
  leave(actor: LineupActor, lineupId: string) {
    return this.mutate(lineupId, (l, now) => [l.leave(actor.userId, now)]);
  }

  /** LU-10, EC-L11 */
  async edit(
    actor: LineupActor,
    lineupId: string,
    change: Partial<LineupDetails> & { needed?: number },
  ): Promise<Result<LineupChange, ChangeError>> {
    if (change.note && needsModeration(change.note)) return err('INVALID_NOTE');
    return this.mutate(
      lineupId,
      (l, now) => l.edit(change, now),
      (l) => l.authorId === actor.userId,
    );
  }

  /** LU-11: egasi yopadi */
  close(actor: LineupActor, lineupId: string) {
    return this.mutate(
      lineupId,
      (l, now) => l.close(now),
      (l) => l.authorId === actor.userId,
    );
  }

  /** LU-11, EC-L4, EC-L15: bandlov faol emas — e'lon bekor (qabul qilinganlarga xabar boradi) */
  async cancelForBooking(bookingId: string, reason: CancelReason): Promise<LineupChange | null> {
    const lineup = await this.store.findActiveByBooking(bookingId);
    if (!lineup) return null;
    const r = await this.mutate(lineup.id, (l, now) => l.cancel(reason, now));
    return r.ok ? r.value : null;
  }

  /** LU-14, EC-L14: bloklangan foydalanuvchi — e'lonlari bekor, so'rovlari olib tashlanadi */
  async dropUser(userId: string): Promise<LineupChange[]> {
    const result: LineupChange[] = [];
    for (const l of await this.store.listActiveByAuthor(userId)) {
      const r = await this.mutate(l.id, (x, now) => x.cancel('AUTHOR_BLOCKED', now));
      if (r.ok) result.push(r.value);
    }
    for (const l of await this.store.listActiveByParticipant(userId)) {
      const r = await this.mutate(l.id, (x, now) => {
        const changed = x.dropUser(userId, now);
        return changed ? [changed] : [];
      });
      if (r.ok) result.push(r.value);
    }
    return result;
  }

  /**
   * Fon jarayoni (LU-8, LU-11): o'yin boshlangan e'lonlar `MUDDATI O'TDI`, 30 daqiqa qolganda
   * kutilayotgan so'rovlar `MUDDATI O'TDI`. Idempotent.
   */
  async sweep(limit = 200): Promise<LineupChange[]> {
    const now = this.clock.now();
    const due = await this.store.listDue(now, new Date(now.getTime() + CUTOFF_MS), limit);
    const result: LineupChange[] = [];
    for (const lineup of due) {
      const r = await this.mutate(lineup.id, (l, at) => [...l.expirePending(at), ...l.expire(at)]);
      if (r.ok) result.push(r.value);
    }
    return result;
  }

  /**
   * EC-L4, EC-L15: bandlovi endi `CONFIRMED` bo'lmagan faol e'lonlar `BEKOR` (holatdan aniqlanadi,
   * ADR-0006 — Booking Lineup'ni bilmaydi; bandlovni qaysi yo'l bilan bekor qilinganidan qat'i nazar).
   */
  async reconcileBookings(limit = 500): Promise<LineupChange[]> {
    const result: LineupChange[] = [];
    for (const lineup of await this.store.listActive(limit)) {
      const booking = await this.bookingQueries.byId(lineup.bookingId);
      if (booking?.status === 'CONFIRMED') continue;
      const r = await this.cancelForBooking(lineup.bookingId, 'BOOKING_INACTIVE');
      if (r) result.push(r);
    }
    return result;
  }

  /** LU-8: 2 soat javobsiz so'rovlar — e'lon egasiga bir marta eslatma (atomik: versiya bilan) */
  async dueReminders(limit = 100): Promise<{ lineup: Lineup; request: JoinRequest }[]> {
    const before = new Date(this.clock.now().getTime() - REMIND_AFTER_MS);
    const result: { lineup: Lineup; request: JoinRequest }[] = [];
    for (const lineup of await this.store.listWithStalePending(before, limit)) {
      const stale = lineup.pending.filter((p) => p.createdAt <= before && !p.remindedAt);
      const r = await this.mutate(lineup.id, (l, now) => {
        for (const p of stale)
          if (l.activeRequestOf(p.userId)?.status === 'PENDING') l.markReminded(p.userId, now);
        return l.pending.filter((p) => p.remindedAt?.getTime() === now.getTime());
      });
      if (r.ok)
        for (const request of r.value.changed) result.push({ lineup: r.value.lineup, request });
    }
    return result;
  }

  /** LU-14, AD-4 */
  async stats(since: Date): Promise<LineupStats> {
    const lineups = await this.store.listCreatedSince(since);
    const requests = lineups.flatMap((l) => l.requests);
    const filled = lineups.filter((l) => l.acceptedCount >= l.needed).length;
    return {
      lineups: lineups.length,
      requests: requests.length,
      accepted: requests.filter((r) => ['ACCEPTED', 'LEFT', 'REMOVED'].includes(r.status)).length,
      filledPct: lineups.length ? Math.round((filled / lineups.length) * 100) : 0,
    };
  }

  /** EC-L5: shu vaqtga tasdiqlangan bandlovi yoki qabul qilingan boshqa e'loni bor */
  private async hasOverlap(userId: string, lineup: Lineup): Promise<boolean> {
    const bookings = await this.bookingQueries.playerUpcoming(userId);
    if (bookings.some((b) => b.status === 'CONFIRMED' && b.range.overlaps(lineup.range)))
      return true;
    const joined = await this.store.listActiveByParticipant(userId);
    return joined.some(
      (l) =>
        l.id !== lineup.id &&
        l.activeRequestOf(userId)?.status === 'ACCEPTED' &&
        l.range.overlaps(lineup.range),
    );
  }

  /** O'qish → o'zgartirish → versiya bilan yozish; parallel o'zgarishda qayta urinadi (EC-L1, EC-L2) */
  private async mutate(
    lineupId: string,
    apply: (l: Lineup, now: Date) => JoinRequest[],
    allowed: (l: Lineup) => boolean = () => true,
  ): Promise<Result<LineupChange, ChangeError>> {
    for (let attempt = 0; ; attempt++) {
      const lineup = await this.store.findById(lineupId as LineupId);
      if (!lineup) return err('NOT_FOUND');
      if (!allowed(lineup)) return err('FORBIDDEN');
      let changed: JoinRequest[];
      try {
        changed = apply(lineup, this.clock.now());
      } catch (error) {
        if (error instanceof LineupRuleError) return err(error.reason);
        if (error instanceof InvalidLineupError) return err('INVALID');
        throw error;
      }
      try {
        await this.store.save(lineup);
        return ok({ lineup, changed });
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError) || attempt >= RETRIES) throw error;
      }
    }
  }

  /** Ulashish havolasi uchun qisqa kod: LU-XXXXXXX */
  private code(): string {
    const id = this.ids.next();
    return `LU-${BigInt(`0x${id.slice(-10)}`)
      .toString(36)
      .toUpperCase()
      .padStart(7, '0')
      .slice(-7)}`;
  }
}

/** Lenta filtri (LU-4): shahar vaqti bo'yicha `offset` kunning [00:00, ertasi 00:00) oralig'i */
function dayBounds(now: Date, timeZone: string, offset: number): { from: Date; to: Date } {
  const date = addDays(zonedParts(now, timeZone).date, offset);
  return { from: zonedToUtc(date, 0, timeZone), to: zonedToUtc(addDays(date, 1), 0, timeZone) };
}
