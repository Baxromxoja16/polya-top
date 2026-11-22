import {
  AggregateRoot,
  addDays,
  type Brand,
  createDomainEvent,
  DomainError,
  daysBetween,
  type LocalDate,
  weekdayOf,
} from '@polya/shared-kernel';
import type { Guest } from './booking.js';

export type StandingBookingId = Brand<string, 'StandingBookingId'>;

/** TZ 4.4.2: doimiy bron holatlari */
export type StandingStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'REJECTED'
  | 'EXPIRED'
  | 'ENDED'
  | 'CANCELLED_BY_PLAYER'
  | 'CANCELLED_BY_OWNER'
  | 'TERMINATED';

/** SB-6, SB-11 */
export type TerminateReason = 'SKIP_LIMIT' | 'NO_SHOW_LIMIT' | 'PLAYER_SUSPENDED';
/** SB-1: o'yinchi so'radi yoki Owner o'zi ochdi */
export type StandingSource = 'PLAYER' | 'OWNER';

export class StandingTransitionError extends DomainError {
  readonly code = 'STANDING_TRANSITION';
}
export class InvalidStandingError extends DomainError {
  readonly code = 'INVALID_STANDING';
}

/** SB-6: ketma-ket ko'pi bilan 2 ta skip */
export const MAX_CONSECUTIVE_SKIPS = 2;
/** SB-6: oxirgi 8 haftada ko'pi bilan 3 ta skip */
export const SKIP_WINDOW_WEEKS = 8;
export const MAX_SKIPS_IN_WINDOW = 3;
/** SB-11: oxirgi 8 haftada 2 ta NO_SHOW — seriya to'xtaydi */
export const MAX_NO_SHOWS_IN_WINDOW = 2;
/** SB-12: bitta o'yinchida faol (PENDING + ACTIVE) doimiy bronlar */
export const MAX_PLAYER_STANDING = 2;
/** SB-3: hafta bandlovlari bandlash ufqidan shuncha kun ko'proq oldinga ochiladi */
export const MATERIALIZE_EXTRA_DAYS = 7;
/** SB-9: tugash sanasidan shuncha kun oldin "uzaytirish" taklifi */
export const ENDING_NOTICE_DAYS = 7;

export const StandingEvents = {
  Requested: 'standing.requested',
  Activated: 'standing.activated',
  Rejected: 'standing.rejected',
  Expired: 'standing.expired',
  Extended: 'standing.extended',
  Ended: 'standing.ended',
  Cancelled: 'standing.cancelled',
  Terminated: 'standing.terminated',
} as const;

export interface StandingHistoryEntry {
  at: Date;
  from: StandingStatus | null;
  to: StandingStatus;
  by: string | null;
  note: string | null;
}

export interface StandingBookingProps {
  code: string;
  pitchId: string;
  venueId: string;
  ownerId: string;
  playerId: string | null;
  guest: Guest | null;
  source: StandingSource;
  /** ISO hafta kuni (1 = dushanba) — `startsOn` biznes kunidan */
  weekday: number;
  /** Biznes kunidagi boshlanish soati: 0..47 (yarim tundan keyin — 24+, EC-S1) */
  hour: number;
  hours: number;
  /** Birinchi hafta (biznes kuni) */
  startsOn: LocalDate;
  /** SB-2, SB-9: oxirgi hafta (shu kun ham kiradi); null — muddatsiz */
  endsOn: LocalDate | null;
  status: StandingStatus;
  terminateReason: TerminateReason | null;
  note: string | null;
  /** SB-3: shu kungacha (shu kun ham) hafta bandlovlari ochilgan */
  materializedUntil: LocalDate | null;
  /** BK-3f bo'yicha so'rov muddati */
  expiresAt: Date | null;
  confirmedBy: string | null;
  /** SB-9: qaysi tugash sanasi uchun "uzaytirish" taklifi yuborilgan */
  endingNoticeFor: LocalDate | null;
  history: StandingHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const LIVE: readonly StandingStatus[] = ['PENDING', 'ACTIVE'];

/**
 * TZ 4.4.2: doimiy bron — bitta maydon, haftaning bitta kuni va vaqti, har hafta.
 * Seriya slot egallamaydi: uning har bir haftasi alohida CONFIRMED `Booking` (seriesId bilan).
 */
export class StandingBooking extends AggregateRoot<StandingBookingId> {
  #p: StandingBookingProps;

  private constructor(id: StandingBookingId, props: StandingBookingProps, version: number) {
    super(id, version);
    this.#p = props;
  }

  /** SB-1a: o'yinchi so'rovi — Owner/Staff bir marta tasdiqlaydi */
  static request(params: {
    id: StandingBookingId;
    code: string;
    pitchId: string;
    venueId: string;
    ownerId: string;
    playerId: string;
    hour: number;
    hours: number;
    startsOn: LocalDate;
    endsOn: LocalDate | null;
    expiresAt: Date;
    now: Date;
  }): StandingBooking {
    const series = new StandingBooking(
      params.id,
      {
        ...base(params),
        playerId: params.playerId,
        guest: null,
        source: 'PLAYER',
        status: 'PENDING',
        expiresAt: params.expiresAt,
        confirmedBy: null,
        history: [{ at: params.now, from: null, to: 'PENDING', by: params.playerId, note: null }],
      },
      0,
    );
    series.emit(StandingEvents.Requested, params.now);
    return series;
  }

  /** SB-1b/c: Owner o'yinchi (rad eta oladi) yoki botda yo'q mijoz uchun ochadi — darhol ACTIVE */
  static openByOwner(params: {
    id: StandingBookingId;
    code: string;
    pitchId: string;
    venueId: string;
    ownerId: string;
    createdBy: string;
    playerId: string | null;
    guest: Guest | null;
    hour: number;
    hours: number;
    startsOn: LocalDate;
    endsOn: LocalDate | null;
    now: Date;
  }): StandingBooking {
    if (!params.playerId && !params.guest)
      throw new InvalidStandingError('Standing booking needs a player or a guest');
    const guest = params.playerId ? null : params.guest;
    if (guest) {
      const n = [...guest.name.trim()].length;
      if (n < 1 || n > 60) throw new InvalidStandingError('Guest name must be 1..60 characters');
    }
    const series = new StandingBooking(
      params.id,
      {
        ...base(params),
        playerId: params.playerId,
        guest: guest ? { name: guest.name.trim(), phone: guest.phone } : null,
        source: 'OWNER',
        status: 'ACTIVE',
        expiresAt: null,
        confirmedBy: params.createdBy,
        history: [
          { at: params.now, from: null, to: 'ACTIVE', by: params.createdBy, note: 'owner' },
        ],
      },
      0,
    );
    series.emit(StandingEvents.Activated, params.now);
    return series;
  }

  static reconstitute(
    id: StandingBookingId,
    props: StandingBookingProps,
    version: number,
  ): StandingBooking {
    return new StandingBooking(id, { ...props, history: [...props.history] }, version);
  }

  get code(): string {
    return this.#p.code;
  }
  get pitchId(): string {
    return this.#p.pitchId;
  }
  get venueId(): string {
    return this.#p.venueId;
  }
  get ownerId(): string {
    return this.#p.ownerId;
  }
  get playerId(): string | null {
    return this.#p.playerId;
  }
  get guest(): Guest | null {
    return this.#p.guest;
  }
  get source(): StandingSource {
    return this.#p.source;
  }
  get weekday(): number {
    return this.#p.weekday;
  }
  get hour(): number {
    return this.#p.hour;
  }
  get hours(): number {
    return this.#p.hours;
  }
  get startsOn(): LocalDate {
    return this.#p.startsOn;
  }
  get endsOn(): LocalDate | null {
    return this.#p.endsOn;
  }
  get status(): StandingStatus {
    return this.#p.status;
  }
  get terminateReason(): TerminateReason | null {
    return this.#p.terminateReason;
  }
  get note(): string | null {
    return this.#p.note;
  }
  get materializedUntil(): LocalDate | null {
    return this.#p.materializedUntil;
  }
  get expiresAt(): Date | null {
    return this.#p.expiresAt;
  }
  get confirmedBy(): string | null {
    return this.#p.confirmedBy;
  }
  get endingNoticeFor(): LocalDate | null {
    return this.#p.endingNoticeFor;
  }
  get history(): readonly StandingHistoryEntry[] {
    return this.#p.history;
  }
  get createdAt(): Date {
    return this.#p.createdAt;
  }
  get updatedAt(): Date {
    return this.#p.updatedAt;
  }

  /** PENDING yoki ACTIVE */
  get isLive(): boolean {
    return LIVE.includes(this.#p.status);
  }

  isExpiredAt(now: Date): boolean {
    return this.#p.status === 'PENDING' && this.#p.expiresAt !== null && now >= this.#p.expiresAt;
  }

  /** Seriyaning `from`..`to` (ikkalasi ham kiradi) oralig'idagi hafta kunlari */
  datesBetween(from: LocalDate, to: LocalDate): LocalDate[] {
    const last = this.#p.endsOn && this.#p.endsOn < to ? this.#p.endsOn : to;
    let d = from < this.#p.startsOn ? this.#p.startsOn : from;
    const shift = (this.#p.weekday - weekdayOf(d) + 7) % 7;
    d = addDays(d, shift);
    const dates: LocalDate[] = [];
    for (; d <= last; d = addDays(d, 7)) dates.push(d);
    return dates;
  }

  /** SB-3: ochilmagan sanalar (`until`gacha) */
  pendingDates(until: LocalDate): LocalDate[] {
    const from = this.#p.materializedUntil
      ? addDays(this.#p.materializedUntil, 1)
      : this.#p.startsOn;
    return from > until ? [] : this.datesBetween(from, until);
  }

  /** SB-3: oyna surildi */
  advance(until: LocalDate, now: Date): void {
    if (this.#p.status !== 'ACTIVE') throw new StandingTransitionError('Series is not active');
    if (this.#p.materializedUntil && until <= this.#p.materializedUntil) return;
    this.#p.materializedUntil = until;
    this.#p.updatedAt = now;
  }

  /** SB-4 */
  confirm(by: string, now: Date): void {
    if (this.isExpiredAt(now)) throw new StandingTransitionError('Pending request has expired');
    this.move(['PENDING'], 'ACTIVE', by, null, now);
    this.#p.confirmedBy = by;
    this.#p.expiresAt = null;
    this.emit(StandingEvents.Activated, now);
  }

  reject(by: string | null, note: string | null, now: Date): void {
    this.move(['PENDING'], 'REJECTED', by, note, now);
    this.#p.note = cleanNote(note);
    this.emit(StandingEvents.Rejected, now);
  }

  expire(now: Date): void {
    if (!this.isExpiredAt(now)) throw new StandingTransitionError('Request has not expired yet');
    this.move(['PENDING'], 'EXPIRED', null, null, now);
    this.emit(StandingEvents.Expired, now);
  }

  /** SB-10 (va EC-SB10: Owner ochgan seriyani rad etish) */
  cancelByPlayer(by: string, now: Date): void {
    this.move(['PENDING', 'ACTIVE'], 'CANCELLED_BY_PLAYER', by, null, now);
    this.emit(StandingEvents.Cancelled, now);
  }

  /** SB-10: faqat sabab bilan */
  cancelByOwner(by: string | null, note: string, now: Date): void {
    const reason = cleanNote(note);
    if (!reason) throw new InvalidStandingError('Owner must give a reason to cancel');
    this.move(['PENDING', 'ACTIVE'], 'CANCELLED_BY_OWNER', by, reason, now);
    this.#p.note = reason;
    this.emit(StandingEvents.Cancelled, now);
  }

  /** SB-6, SB-11 */
  terminate(reason: TerminateReason, now: Date): void {
    this.move(['ACTIVE'], 'TERMINATED', null, reason, now);
    this.#p.terminateReason = reason;
    this.emit(StandingEvents.Terminated, now);
  }

  /** SB-9: yangi tugash sanasi yoki muddatsiz (null) */
  extend(endsOn: LocalDate | null, by: string, now: Date): void {
    if (this.#p.status !== 'ACTIVE') throw new StandingTransitionError('Series is not active');
    if (endsOn !== null) {
      if (endsOn < this.#p.startsOn) throw new InvalidStandingError('End is before the start');
      if (this.#p.endsOn === null || endsOn <= this.#p.endsOn)
        throw new InvalidStandingError('Extension must move the end forward');
    }
    // Eski tugashdan keyingi sanalar hali ochilmagan — oyna shu yerdan davom etadi
    const oldEnd = this.#p.endsOn;
    if (oldEnd && this.#p.materializedUntil && this.#p.materializedUntil > oldEnd)
      this.#p.materializedUntil = oldEnd;
    this.#p.endsOn = endsOn;
    this.#p.updatedAt = now;
    this.#p.history = [
      ...this.#p.history,
      { at: now, from: 'ACTIVE', to: 'ACTIVE', by, note: `extend:${endsOn ?? 'open'}` },
    ];
    this.emit(StandingEvents.Extended, now);
  }

  /** SB-9: oxirgi hafta o'tdi */
  end(today: LocalDate, now: Date): void {
    if (this.#p.endsOn === null || today <= this.#p.endsOn)
      throw new StandingTransitionError('Series has not ended yet');
    this.move(['ACTIVE'], 'ENDED', null, null, now);
    this.emit(StandingEvents.Ended, now);
  }

  /** SB-9: taklif shu tugash sanasi uchun allaqachon yuborilgan bo'lsa — false */
  markEndingNotice(now: Date): boolean {
    if (this.#p.endsOn === null || this.#p.endingNoticeFor === this.#p.endsOn) return false;
    this.#p.endingNoticeFor = this.#p.endsOn;
    this.#p.updatedAt = now;
    return true;
  }

  private move(
    from: StandingStatus[],
    to: StandingStatus,
    by: string | null,
    note: string | null,
    now: Date,
  ): void {
    const current = this.#p.status;
    if (!from.includes(current))
      throw new StandingTransitionError('Illegal standing booking transition', {
        from: current,
        to,
      });
    this.#p.status = to;
    this.#p.updatedAt = now;
    this.#p.history = [
      ...this.#p.history,
      { at: now, from: current, to, by, note: cleanNote(note) },
    ];
  }

  private emit(type: string, now: Date): void {
    this.raise(
      createDomainEvent({
        type,
        aggregateId: this.id,
        occurredAt: now,
        payload: { status: this.#p.status, pitchId: this.#p.pitchId, playerId: this.#p.playerId },
      }),
    );
  }
}

function base(p: {
  code: string;
  pitchId: string;
  venueId: string;
  ownerId: string;
  hour: number;
  hours: number;
  startsOn: LocalDate;
  endsOn: LocalDate | null;
  now: Date;
}) {
  if (!Number.isInteger(p.hour) || p.hour < 0 || p.hour > 47)
    throw new InvalidStandingError('Hour must be 0..47');
  if (!Number.isInteger(p.hours) || p.hours < 1 || p.hours > 12)
    throw new InvalidStandingError('Duration must be 1..12 hours');
  if (p.endsOn !== null && p.endsOn < p.startsOn)
    throw new InvalidStandingError('End is before the start');
  return {
    code: p.code,
    pitchId: p.pitchId,
    venueId: p.venueId,
    ownerId: p.ownerId,
    weekday: weekdayOf(p.startsOn),
    hour: p.hour,
    hours: p.hours,
    startsOn: p.startsOn,
    endsOn: p.endsOn,
    terminateReason: null,
    note: null,
    materializedUntil: null,
    endingNoticeFor: null,
    createdAt: p.now,
    updatedAt: p.now,
  };
}

function cleanNote(note: string | null): string | null {
  return note?.trim().slice(0, 300) || null;
}

// --- SB-6 / SB-11: hafta natijalari bo'yicha qoidalar (sof funksiyalar) ---

/**
 * Seriyadagi bitta hafta natijasi:
 * SKIPPED — o'yinchi o'tkazdi; NO_SHOW — kelmadi; NEUTRAL — Owner bekor qildi (hisobga kirmaydi,
 * ketma-ketlikni ham uzmaydi); KEPT — o'ynaldi yoki hali kuchda (ketma-ketlikni uzadi).
 */
export type WeekOutcome = 'SKIPPED' | 'NO_SHOW' | 'NEUTRAL' | 'KEPT';

export interface SeriesWeek {
  date: LocalDate;
  outcome: WeekOutcome;
}

export interface SkipCheck {
  allowed: boolean;
  /** Shu skip bilan ketma-ket o'tkazilganlar */
  consecutive: number;
  /** Shu skip bilan 8 haftalik eng zich oynadagi skiplar */
  inWindow: number;
}

/** SB-6: `date` haftasini o'tkazish mumkinmi (chegaradan oshsa seriya to'xtaydi) */
export function checkSkip(weeks: readonly SeriesWeek[], date: LocalDate): SkipCheck {
  const marked = new Map(weeks.map((w) => [w.date, w.outcome]));
  marked.set(date, 'SKIPPED');
  const ordered = [...marked.entries()]
    .filter(([, o]) => o !== 'NEUTRAL')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const at = ordered.findIndex(([d]) => d === date);
  let consecutive = 1;
  for (let i = at - 1; i >= 0 && ordered[i]?.[1] === 'SKIPPED'; i--) consecutive++;
  for (let i = at + 1; i < ordered.length && ordered[i]?.[1] === 'SKIPPED'; i++) consecutive++;

  const skipped = [...marked.entries()].filter(([, o]) => o === 'SKIPPED').map(([d]) => d);
  let inWindow = 0;
  const span = SKIP_WINDOW_WEEKS * 7;
  for (let k = 0; k < SKIP_WINDOW_WEEKS; k++) {
    const start = addDays(date, -7 * k);
    const n = skipped.filter((d) => {
      const offset = daysBetween(start, d);
      return offset >= 0 && offset < span;
    }).length;
    inWindow = Math.max(inWindow, n);
  }
  return {
    allowed: consecutive <= MAX_CONSECUTIVE_SKIPS && inWindow <= MAX_SKIPS_IN_WINDOW,
    consecutive,
    inWindow,
  };
}

/** SB-13: "8 haftada N/3 o'tkazish" — `today`dan oldingi va keyingi 8 haftalik oyna */
export function skipsInWindow(weeks: readonly SeriesWeek[], today: LocalDate): number {
  const from = addDays(today, -(SKIP_WINDOW_WEEKS * 7 - 1));
  return weeks.filter((w) => w.outcome === 'SKIPPED' && w.date >= from).length;
}

/** SB-11: oxirgi 8 haftada NO_SHOW chegarasi */
export function reachedNoShowLimit(weeks: readonly SeriesWeek[], today: LocalDate): boolean {
  const from = addDays(today, -(SKIP_WINDOW_WEEKS * 7 - 1));
  const n = weeks.filter((w) => w.outcome === 'NO_SHOW' && w.date >= from && w.date <= today);
  return n.length >= MAX_NO_SHOWS_IN_WINDOW;
}

/** Hafta bandlovi holatidan SB-6/SB-11 natijasi */
export function weekOutcome(b: {
  status: string;
  skip: boolean;
  businessDate: LocalDate;
}): SeriesWeek {
  const outcome: WeekOutcome =
    b.status === 'CANCELLED_BY_PLAYER'
      ? b.skip
        ? 'SKIPPED'
        : 'NEUTRAL'
      : b.status === 'NO_SHOW'
        ? 'NO_SHOW'
        : b.status === 'CONFIRMED' || b.status === 'COMPLETED'
          ? 'KEPT'
          : 'NEUTRAL';
  return { date: b.businessDate, outcome };
}
