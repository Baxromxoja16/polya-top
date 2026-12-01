import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema.js';
import { LineupService } from '../application/lineup.service.js';
import { LineupNotifier } from './lineup-notifier.js';

export interface LineupSweepReport {
  /** Muddati o'tgan e'lonlar va kutilayotgan so'rovlar bo'yicha o'zgarishlar */
  swept: number;
  /** EC-L4: bandlovi bekor bo'lgani uchun yopilgan e'lonlar */
  cancelled: number;
  /** LU-8 */
  reminders: number;
}

/**
 * Davriy ishlar (TZ LU-8, LU-11, EC-L4). Hammasi holatdan aniqlanadi va idempotent (ADR-0006):
 * o'zgarishlar optimistic versiya bilan, eslatma — `remindedAt` belgisi bilan bir marta.
 * Interval `BOOKING_SWEEP_SECONDS` (0 — o'chiq, testlar `run()`ni o'zi chaqiradi).
 */
@Injectable()
export class LineupSweeper implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #logger = new Logger(LineupSweeper.name);
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(
    private readonly lineups: LineupService,
    private readonly notifier: LineupNotifier,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.config.get('BOOKING_SWEEP_SECONDS', { infer: true });
    if (seconds > 0) this.#timer = setInterval(() => void this.run(), seconds * 1000);
  }

  onApplicationShutdown(): void {
    if (this.#timer) clearInterval(this.#timer);
  }

  async run(): Promise<LineupSweepReport> {
    const report: LineupSweepReport = { swept: 0, cancelled: 0, reminders: 0 };
    if (this.#running) return report;
    this.#running = true;
    try {
      // Avval bekor bo'lgan bandlovlar: muddat jarayoni ularni "o'tdi" deb belgilab qo'ymasin
      for (const change of await this.lineups.reconcileBookings()) {
        await this.notifier.notifyCancelled(change);
        report.cancelled++;
      }
      for (const change of await this.lineups.sweep()) {
        await this.notifier.notifyChanges(change, null);
        report.swept += change.changed.length;
      }
      for (const { lineup, request } of await this.lineups.dueReminders()) {
        await this.notifier.remindAuthor(lineup, request);
        report.reminders++;
      }
      return report;
    } catch (error) {
      this.#logger.error({ err: error }, 'Lineup sweep failed');
      return report;
    } finally {
      this.#running = false;
    }
  }
}
