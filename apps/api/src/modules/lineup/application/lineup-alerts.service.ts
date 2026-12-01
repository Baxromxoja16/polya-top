import { Injectable } from '@nestjs/common';
import { Clock, zonedParts } from '@polya/shared-kernel';
import { BookingQueries } from '../../booking/index.js';
import { IdentityQueries } from '../../identity/index.js';
import type { Lineup } from '../domain/lineup.js';
import { LineupAlertStore } from '../domain/lineup-store.js';

/** LU-13: kuniga ko'pi bilan */
export const ALERTS_PER_DAY = 5;
/** LU-13: shahar vaqti bilan 08:00–22:00 */
export const ALERT_FROM_HOUR = 8;
export const ALERT_TO_HOUR = 22;

/**
 * "Odam kerak" xabarlari (TZ LU-13): faqat o'zi yoqqanlarga, standart — o'chiq. Bu foydalanuvchi
 * so'ragan xabar, MK-2 limitiga kirmaydi; tun vaqtida yuborilmaydi va keyinga surilmaydi.
 */
@Injectable()
export class LineupAlertsService {
  constructor(
    private readonly store: LineupAlertStore,
    private readonly identity: IdentityQueries,
    private readonly bookings: BookingQueries,
    private readonly clock: Clock,
  ) {}

  isEnabled(userId: string): Promise<boolean> {
    return this.store.isEnabled(userId);
  }

  setEnabled(userId: string, cityId: string | null, enabled: boolean): Promise<void> {
    return this.store.setEnabled(userId, cityId, enabled);
  }

  /**
   * Yangi e'lon kimga yuborilishi kerak (kunlik limit shu yerda band qilinadi).
   * Yuborilmaydi: egasiga, bloklanganlarga, botni bloklaganlarga, shu vaqtda o'yini borlarga.
   */
  async recipients(lineup: Lineup, timeZone: string): Promise<string[]> {
    const local = zonedParts(this.clock.now(), timeZone);
    if (local.hour < ALERT_FROM_HOUR || local.hour >= ALERT_TO_HOUR) return [];
    const result: string[] = [];
    for (const userId of await this.store.subscribers(lineup.cityId)) {
      if (userId === lineup.authorId) continue;
      const [account, contact] = await Promise.all([
        this.identity.accountOf(userId),
        this.identity.contactOf(userId),
      ]);
      if (!account || account.blocked || !contact || contact.botBlocked) continue;
      const busy = (await this.bookings.playerUpcoming(userId)).some(
        (b) => b.status === 'CONFIRMED' && b.range.overlaps(lineup.range),
      );
      if (busy) continue;
      if (await this.store.claimDaily(userId, local.date, ALERTS_PER_DAY)) result.push(userId);
    }
    return result;
  }
}
