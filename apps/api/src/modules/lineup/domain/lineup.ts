import {
  AggregateRoot,
  type Brand,
  DomainError,
  type LocalDate,
  type TimeRange,
} from '@polya/shared-kernel';

export type LineupId = Brand<string, 'LineupId'>;

/** TZ 4.10: OCHIQ / TO'LDI / YOPILDI / MUDDATI O'TDI / BEKOR */
export type LineupStatus = 'OPEN' | 'FULL' | 'CLOSED' | 'EXPIRED' | 'CANCELLED';
/** KUTILMOQDA / QABUL / RAD / QAYTARIB OLINDI / MUDDATI O'TDI / CHIQDI / CHIQARILDI */
export type JoinStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'WITHDRAWN'
  | 'EXPIRED'
  | 'LEFT'
  | 'REMOVED';
/** Rad sababi: egasi / joy qolmadi / e'lon yopildi */
export type DeclineReason = 'AUTHOR' | 'FULL' | 'CLOSED';
export type LineupLevel = 'CASUAL' | 'MEDIUM' | 'STRONG';
export type CancelReason = 'BOOKING_INACTIVE' | 'AUTHOR_BLOCKED';

export const LINEUP_LEVELS: readonly LineupLevel[] = ['CASUAL', 'MEDIUM', 'STRONG'];

/** LU-3 */
export const NEEDED_MIN = 1;
export const NEEDED_MAX = 10;
export const COST_MAX = 500_000;
export const NOTE_MAX = 200;
/** LU-5: "Necha kishisiz?" — 1 / 2 / 3 */
export const PARTY_MAX = 3;
/** LU-1, LU-8, EC-L7: e'lon berish va qo'shilish o'yinga 30 daqiqa qolguncha */
export const CUTOFF_MINUTES = 30;
/** EC-L13: qaytarib olingandan keyin shu e'longa yana bitta urinish */
export const MAX_ATTEMPTS = 2;

const CUTOFF_MS = CUTOFF_MINUTES * 60_000;

export class InvalidLineupError extends DomainError {
  readonly code = 'INVALID_LINEUP';
}
/** Qoidaga zid amal; `reason` application qatlamida foydalanuvchi xatosiga aylantiriladi */
export class LineupRuleError extends DomainError {
  readonly code = 'LINEUP_RULE';
  constructor(
    readonly reason: LineupRule,
    details?: Record<string, unknown>,
  ) {
    super(reason, details);
  }
}

export type LineupRule =
  | 'TOO_LATE'
  | 'NOT_OPEN'
  | 'NO_SEATS'
  | 'OWN_LINEUP'
  | 'ALREADY_REQUESTED'
  | 'NOT_ALLOWED_AGAIN'
  | 'NOT_FOUND'
  | 'NOT_PENDING'
  | 'NOT_ACCEPTED'
  | 'BELOW_ACCEPTED'
  | 'NOT_AUTHOR';

export interface JoinRequest {
  userId: string;
  size: number;
  status: JoinStatus;
  declineReason: DeclineReason | null;
  createdAt: Date;
  decidedAt: Date | null;
  /** LU-8: egasiga eslatma yuborilgan vaqt */
  remindedAt: Date | null;
}

export interface LineupDetails {
  level: LineupLevel | null;
  /** Bir kishiga, so'mda */
  costPerPerson: number | null;
  note: string | null;
}

export interface LineupProps extends LineupDetails {
  code: string;
  bookingId: string;
  authorId: string;
  cityId: string;
  venueId: string;
  pitchId: string;
  range: TimeRange;
  businessDate: LocalDate;
  needed: number;
  status: LineupStatus;
  cancelReason: CancelReason | null;
  requests: JoinRequest[];
  createdAt: Date;
  updatedAt: Date;
}

const ACTIVE_LINEUP: readonly LineupStatus[] = ['OPEN', 'FULL'];
const ACTIVE_REQUEST: readonly JoinStatus[] = ['PENDING', 'ACCEPTED'];

/**
 * "O'yinchi qidiryapmiz" e'loni (TZ 4.10). Qo'shilish so'rovlari aggregate ichida — joylar
 * invarianti (`qabul qilinganlar ≤ kerakli son`) bitta hujjatda, `version` bilan himoyalanadi (EC-L1).
 * Metodlar o'zgargan so'rovlarni qaytaradi: application qatlami ularga xabar yuboradi.
 */
export class Lineup extends AggregateRoot<LineupId> {
  #p: LineupProps;

  private constructor(id: LineupId, props: LineupProps, version: number) {
    super(id, version);
    this.#p = props;
  }

  /** LU-1, LU-3. Bandlov egasi va holati application qatlamida tekshiriladi. */
  static open(params: {
    id: LineupId;
    code: string;
    bookingId: string;
    authorId: string;
    cityId: string;
    venueId: string;
    pitchId: string;
    range: TimeRange;
    businessDate: LocalDate;
    needed: number;
    details: Partial<LineupDetails>;
    now: Date;
  }): Lineup {
    // Qo'shilish muddati bilan bir xil chegara: ochilgan e'longa qo'shilib bo'lishi kerak
    if (params.range.start.getTime() - params.now.getTime() <= CUTOFF_MS)
      throw new LineupRuleError('TOO_LATE');
    return new Lineup(
      params.id,
      {
        code: params.code,
        bookingId: params.bookingId,
        authorId: params.authorId,
        cityId: params.cityId,
        venueId: params.venueId,
        pitchId: params.pitchId,
        range: params.range,
        businessDate: params.businessDate,
        needed: validNeeded(params.needed),
        ...validDetails({
          level: null,
          costPerPerson: null,
          note: null,
          ...defined(params.details),
        }),
        status: 'OPEN',
        cancelReason: null,
        requests: [],
        createdAt: params.now,
        updatedAt: params.now,
      },
      0,
    );
  }

  static reconstitute(id: LineupId, props: LineupProps, version: number): Lineup {
    return new Lineup(id, { ...props, requests: props.requests.map((r) => ({ ...r })) }, version);
  }

  get code(): string {
    return this.#p.code;
  }
  get bookingId(): string {
    return this.#p.bookingId;
  }
  get authorId(): string {
    return this.#p.authorId;
  }
  get cityId(): string {
    return this.#p.cityId;
  }
  get venueId(): string {
    return this.#p.venueId;
  }
  get pitchId(): string {
    return this.#p.pitchId;
  }
  get range(): TimeRange {
    return this.#p.range;
  }
  get businessDate(): LocalDate {
    return this.#p.businessDate;
  }
  get needed(): number {
    return this.#p.needed;
  }
  get level(): LineupLevel | null {
    return this.#p.level;
  }
  get costPerPerson(): number | null {
    return this.#p.costPerPerson;
  }
  get note(): string | null {
    return this.#p.note;
  }
  get status(): LineupStatus {
    return this.#p.status;
  }
  get cancelReason(): CancelReason | null {
    return this.#p.cancelReason;
  }
  get requests(): readonly JoinRequest[] {
    return this.#p.requests;
  }
  get createdAt(): Date {
    return this.#p.createdAt;
  }
  get updatedAt(): Date {
    return this.#p.updatedAt;
  }
  get isActive(): boolean {
    return ACTIVE_LINEUP.includes(this.#p.status);
  }
  /** Qabul qilinganlar (kishi soni, "+ do'stlarim" bilan) */
  get acceptedCount(): number {
    return this.#p.requests
      .filter((r) => r.status === 'ACCEPTED')
      .reduce((sum, r) => sum + r.size, 0);
  }
  get seatsLeft(): number {
    return Math.max(0, this.#p.needed - this.acceptedCount);
  }
  get accepted(): readonly JoinRequest[] {
    return this.#p.requests.filter((r) => r.status === 'ACCEPTED');
  }
  get pending(): readonly JoinRequest[] {
    return this.#p.requests.filter((r) => r.status === 'PENDING');
  }
  /** LU-8: kutilayotgan so'rovlar va yangi qo'shilish shu paytgacha */
  get joinDeadline(): Date {
    return new Date(this.#p.range.start.getTime() - CUTOFF_MS);
  }

  /** Foydalanuvchining shu e'londagi faol (PENDING/ACCEPTED) so'rovi */
  activeRequestOf(userId: string): JoinRequest | null {
    return (
      this.#p.requests.find((r) => r.userId === userId && ACTIVE_REQUEST.includes(r.status)) ?? null
    );
  }

  /** Lenta va xabar uchun: hozir qo'shilsa bo'ladimi */
  isJoinableAt(now: Date): boolean {
    return this.#p.status === 'OPEN' && now < this.joinDeadline;
  }

  /** EC-L12: "Necha kishisiz?" tugmalari — faqat qolgan joyga sig'adigani */
  partySizes(): number[] {
    const max = Math.min(PARTY_MAX, this.seatsLeft);
    return Array.from({ length: max }, (_, i) => i + 1);
  }

  /** LU-5, EC-L3, EC-L7, EC-L8, EC-L12, EC-L13, EC-B2 */
  requestJoin(userId: string, size: number, now: Date): JoinRequest {
    if (userId === this.#p.authorId) throw new LineupRuleError('OWN_LINEUP');
    if (this.#p.status !== 'OPEN') throw new LineupRuleError('NOT_OPEN');
    if (now >= this.joinDeadline) throw new LineupRuleError('TOO_LATE');
    if (this.activeRequestOf(userId)) throw new LineupRuleError('ALREADY_REQUESTED');
    const mine = this.#p.requests.filter((r) => r.userId === userId);
    if (
      mine.some(
        (r) => r.status === 'REMOVED' || (r.status === 'DECLINED' && r.declineReason === 'AUTHOR'),
      ) ||
      mine.length >= MAX_ATTEMPTS
    )
      throw new LineupRuleError('NOT_ALLOWED_AGAIN');
    if (!Number.isInteger(size) || size < 1 || size > PARTY_MAX)
      throw new InvalidLineupError('Party size must be 1..3', { size });
    if (size > this.seatsLeft) throw new LineupRuleError('NO_SEATS');
    const request: JoinRequest = {
      userId,
      size,
      status: 'PENDING',
      declineReason: null,
      createdAt: now,
      decidedAt: null,
      remindedAt: null,
    };
    this.#p.requests.push(request);
    this.touch(now);
    return request;
  }

  /** LU-7, EC-L1, EC-L12: joy yetmasa so'rov `RAD (joy qolmadi)` bo'ladi. @returns o'zgargan so'rovlar */
  accept(userId: string, now: Date): { accepted: boolean; changed: JoinRequest[] } {
    const request = this.pendingOf(userId);
    if (this.#p.status !== 'OPEN') throw new LineupRuleError('NOT_OPEN');
    if (request.size > this.seatsLeft) {
      this.decide(request, 'DECLINED', now, 'FULL');
      this.touch(now);
      return { accepted: false, changed: [request] };
    }
    this.decide(request, 'ACCEPTED', now);
    const changed = [request, ...this.refreshFullness(now)];
    this.touch(now);
    return { accepted: true, changed };
  }

  /** LU-7: egasi rad etadi — shu e'longa qayta so'rov yo'q */
  decline(userId: string, now: Date): JoinRequest {
    const request = this.pendingOf(userId);
    this.decide(request, 'DECLINED', now, 'AUTHOR');
    this.touch(now);
    return request;
  }

  /** LU-8: qo'shiluvchi o'z so'rovini qaytarib oladi */
  withdraw(userId: string, now: Date): JoinRequest {
    const request = this.pendingOf(userId);
    this.decide(request, 'WITHDRAWN', now);
    this.touch(now);
    return request;
  }

  /** LU-9: qabul qilingan o'yinchi chiqadi — joy qayta ochiladi */
  leave(userId: string, now: Date): JoinRequest {
    return this.release(userId, 'LEFT', now);
  }

  /** LU-9: egasi chiqaradi — shu e'longa qayta so'rov yo'q */
  remove(userId: string, now: Date): JoinRequest {
    return this.release(userId, 'REMOVED', now);
  }

  /** LU-10, EC-L11. @returns joy qolmagani uchun avtomatik rad etilganlar */
  edit(change: Partial<LineupDetails> & { needed?: number }, now: Date): JoinRequest[] {
    if (!this.isActive) throw new LineupRuleError('NOT_OPEN');
    let changed: JoinRequest[] = [];
    if (change.needed !== undefined) {
      const needed = validNeeded(change.needed);
      if (needed < this.acceptedCount)
        throw new LineupRuleError('BELOW_ACCEPTED', { accepted: this.acceptedCount });
      this.#p.needed = needed;
      changed = this.refreshFullness(now);
    }
    const { needed: _, ...details } = change;
    Object.assign(
      this.#p,
      validDetails({
        level: this.#p.level,
        costPerPerson: this.#p.costPerPerson,
        note: this.#p.note,
        ...defined(details),
      }),
    );
    this.touch(now);
    return changed;
  }

  /** LU-11: egasi yopadi. @returns rad etilgan kutayotganlar */
  close(now: Date): JoinRequest[] {
    if (!this.isActive) throw new LineupRuleError('NOT_OPEN');
    this.#p.status = 'CLOSED';
    return this.finish(now, 'DECLINED');
  }

  /** LU-11, EC-L4, EC-L14, EC-L15: bandlov bekor bo'ldi yoki egasi bloklandi. Idempotent. */
  cancel(reason: CancelReason, now: Date): JoinRequest[] {
    if (!this.isActive) return [];
    this.#p.status = 'CANCELLED';
    this.#p.cancelReason = reason;
    return this.finish(now, 'DECLINED');
  }

  /** LU-11: o'yin boshlandi. Idempotent. */
  expire(now: Date): JoinRequest[] {
    if (!this.isActive || now < this.#p.range.start) return [];
    this.#p.status = 'EXPIRED';
    return this.finish(now, 'EXPIRED');
  }

  /** LU-8: o'yinga 30 daqiqa qolganda kutilayotgan so'rovlar muddati o'tadi. Idempotent. */
  expirePending(now: Date): JoinRequest[] {
    if (now < this.joinDeadline) return [];
    const expired = this.pending.map((r) => this.decide(r, 'EXPIRED', now));
    if (expired.length) this.touch(now);
    return expired;
  }

  /** EC-L14: bloklangan qo'shiluvchi — faol so'rovi bekor. @returns o'zgargan so'rov */
  dropUser(userId: string, now: Date): JoinRequest | null {
    const request = this.activeRequestOf(userId);
    if (!request) return null;
    if (request.status === 'PENDING') this.decide(request, 'WITHDRAWN', now);
    else {
      this.decide(request, 'LEFT', now);
      this.refreshFullness(now);
    }
    this.touch(now);
    return request;
  }

  /** LU-8: 2 soat javobsiz so'rovlar uchun bir martalik eslatma */
  markReminded(userId: string, now: Date): void {
    const request = this.pendingOf(userId);
    request.remindedAt = now;
    this.touch(now);
  }

  private release(userId: string, to: 'LEFT' | 'REMOVED', now: Date): JoinRequest {
    if (!this.isActive) throw new LineupRuleError('NOT_OPEN');
    const request = this.#p.requests.find((r) => r.userId === userId && r.status === 'ACCEPTED');
    if (!request) throw new LineupRuleError('NOT_ACCEPTED');
    this.decide(request, to, now);
    this.refreshFullness(now);
    this.touch(now);
    return request;
  }

  /** TO'LDI ↔ OCHIQ; to'lsa kutayotganlar `RAD (joy qolmadi)` */
  private refreshFullness(now: Date): JoinRequest[] {
    if (this.seatsLeft === 0) {
      this.#p.status = 'FULL';
      return this.pending.map((r) => this.decide(r, 'DECLINED', now, 'FULL'));
    }
    if (this.#p.status === 'FULL') this.#p.status = 'OPEN';
    return [];
  }

  private finish(now: Date, pendingTo: 'DECLINED' | 'EXPIRED'): JoinRequest[] {
    const changed = this.pending.map((r) =>
      this.decide(r, pendingTo, now, pendingTo === 'DECLINED' ? 'CLOSED' : null),
    );
    this.touch(now);
    return changed;
  }

  private pendingOf(userId: string): JoinRequest {
    const request = this.#p.requests.find((r) => r.userId === userId && r.status === 'PENDING');
    if (!request) throw new LineupRuleError('NOT_PENDING');
    return request;
  }

  private decide(
    request: JoinRequest,
    status: JoinStatus,
    now: Date,
    reason: DeclineReason | null = null,
  ): JoinRequest {
    request.status = status;
    request.declineReason = reason;
    request.decidedAt = now;
    return request;
  }

  private touch(now: Date): void {
    this.#p.updatedAt = now;
  }
}

function validNeeded(needed: number): number {
  if (!Number.isInteger(needed) || needed < NEEDED_MIN || needed > NEEDED_MAX)
    throw new InvalidLineupError('Needed players must be 1..10', { needed });
  return needed;
}

/** `undefined` — "o'zgartirilmaydi"; `null` — "tozalash". Spread'da `undefined` qiymatni bosmasin. */
function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function validDetails(d: LineupDetails): LineupDetails {
  if (d.level !== null && !LINEUP_LEVELS.includes(d.level))
    throw new InvalidLineupError('Unknown level', { level: d.level });
  const cost = d.costPerPerson;
  if (cost !== null && (!Number.isInteger(cost) || cost < 0 || cost > COST_MAX))
    throw new InvalidLineupError('Cost per person must be 0..500000', { cost });
  const note = d.note?.trim().replace(/\s+/g, ' ') || null;
  if (note !== null && [...note].length > NOTE_MAX)
    throw new InvalidLineupError('Note is too long', { max: NOTE_MAX });
  return { level: d.level, costPerPerson: cost, note };
}
