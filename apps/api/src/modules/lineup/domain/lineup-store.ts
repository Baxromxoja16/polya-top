import { DomainError } from '@polya/shared-kernel';
import type { Lineup, LineupId } from './lineup.js';

/** LU-1: bitta bandlovga bitta faol e'lon (`activeBookingId` unique) */
export class DuplicateLineupError extends DomainError {
  readonly code = 'DUPLICATE_LINEUP';
}

export interface FeedQuery {
  cityId: string;
  /** Shu paytdan keyin boshlanadiganlar (qo'shilish muddati hali o'tmagan) */
  startAfter: Date;
  startBefore?: Date;
  /** LU-4: o'yinchining o'z e'lonlari lentada chiqmaydi */
  excludeAuthor?: string;
  limit: number;
  offset?: number;
}

export abstract class LineupStore {
  abstract findById(id: LineupId): Promise<Lineup | null>;
  abstract findByCode(code: string): Promise<Lineup | null>;
  /** Bandlovning faol (OCHIQ/TO'LDI) e'loni */
  abstract findActiveByBooking(bookingId: string): Promise<Lineup | null>;
  /** LU-4: OCHIQ e'lonlar, boshlanish vaqti bo'yicha */
  abstract feed(query: FeedQuery): Promise<Lineup[]>;
  abstract countFeed(query: Omit<FeedQuery, 'limit' | 'offset'>): Promise<number>;
  /** "Mening e'lonlarim": faol e'lonlar */
  abstract listActiveByAuthor(authorId: string): Promise<Lineup[]>;
  /** Foydalanuvchi faol (PENDING/ACCEPTED) so'rov qoldirgan faol e'lonlar */
  abstract listActiveByParticipant(userId: string): Promise<Lineup[]>;
  /** LU-5: bir vaqtda kutilayotgan so'rovlar soni */
  abstract countPendingOf(userId: string): Promise<number>;
  /** Fon jarayoni: boshlangan (EXPIRED) yoki kutilayotgan so'rovlari muddati o'tgan e'lonlar */
  abstract listDue(now: Date, joinCutoff: Date, limit: number): Promise<Lineup[]>;
  /** EC-L4: bandlovi bekor bo'lganini tekshirish uchun barcha faol e'lonlar */
  abstract listActive(limit: number): Promise<Lineup[]>;
  /** LU-8: `before` dan oldin kelgan, eslatma yuborilmagan kutilayotgan so'rovi bor e'lonlar */
  abstract listWithStalePending(before: Date, limit: number): Promise<Lineup[]>;
  /** LU-14: statistika uchun `since` dan keyin ochilganlar */
  abstract listCreatedSince(since: Date): Promise<Lineup[]>;
  /** Yangi e'lon: bandlovda faol e'lon bo'lsa `DuplicateLineupError` */
  abstract save(lineup: Lineup): Promise<void>;
}

/** LU-13: "Odam kerak" xabarlari obunasi (standart — o'chiq) */
export abstract class LineupAlertStore {
  abstract isEnabled(userId: string): Promise<boolean>;
  abstract setEnabled(userId: string, cityId: string | null, enabled: boolean): Promise<void>;
  /** Shahardagi obunachilar */
  abstract subscribers(cityId: string): Promise<string[]>;
  /** Kunlik limit: atomik ravishda +1; limitga yetgan bo'lsa `false` (EC-L16) */
  abstract claimDaily(userId: string, date: string, max: number): Promise<boolean>;
}
