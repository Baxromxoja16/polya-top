import type { LocalDate } from '@polya/shared-kernel';
import type { StandingBooking, StandingBookingId, StandingStatus } from './standing-booking.js';

/**
 * Doimiy bronlar ombori (TZ 4.4.2). Hafta bandlovlari bilan birga atomik yozuvlar
 * (`commitSeries`, `commitSeriesRelease`) `BookingStore`da — slot-lock'lar bilan bitta tranzaksiyada.
 */
export abstract class StandingBookingStore {
  abstract findById(id: StandingBookingId): Promise<StandingBooking | null>;
  /** Faqat seriyaning o'zi (hafta bandlovlarisiz): rad etish, muddat, uzaytirish, taklif belgisi */
  abstract save(series: StandingBooking): Promise<void>;
  abstract listByPlayer(
    playerId: string,
    statuses: readonly StandingStatus[],
  ): Promise<StandingBooking[]>;
  abstract listByVenues(
    venueIds: readonly string[],
    statuses: readonly StandingStatus[],
  ): Promise<StandingBooking[]>;
  /** SB-12 */
  abstract countLiveByPlayer(playerId: string): Promise<number>;
  /** EC-B2: o'yinchining shu maydon, kun va soatga faol seriyasi */
  abstract findLiveDuplicate(
    playerId: string,
    pitchId: string,
    weekday: number,
    hour: number,
  ): Promise<StandingBooking | null>;
  abstract findDueForExpiry(now: Date, limit: number): Promise<StandingBooking[]>;
  /** SB-3: oynasi `until`gacha yetmagan ACTIVE seriyalar */
  abstract findNeedingWindow(until: LocalDate, limit: number): Promise<StandingBooking[]>;
  /** SB-9: tugash sanasi `by`gacha bo'lgan ACTIVE seriyalar */
  abstract findEndingBy(by: LocalDate, limit: number): Promise<StandingBooking[]>;
}
