import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Clock, zonedParts } from '@polya/shared-kernel';
import { InlineKeyboard } from 'grammy';
import type { Redis } from 'ioredis';
import type { Env } from '../../../config/env.schema.js';
import { REDIS } from '../../../platform/redis/redis.module.js';
import { TelegramMessenger } from '../../../platform/telegram/telegram-messenger.js';
import { IdentityQueries } from '../../identity/index.js';
import { CatalogQueries } from '../application/catalog.queries.js';
import { PROFILE_GAP_POINTS, type ProfileGap, type Venue } from '../domain/venue.js';
import { catalogMessages } from './telegram/catalog.messages.js';

const DAY_MS = 86_400_000;

/** TZ AD-7: qoidalar — bitta joyda */
export const PROFILE_REMINDER = {
  /** Eslatmalar orasidagi masofa */
  intervalMs: 10 * DAY_MS,
  /** Tasdiqlangandan keyin birinchi eslatmagacha */
  graceMs: 2 * DAY_MS,
  /** Bitta stadionga ko'pi bilan (≈ 2 oy), keyin to'xtaydi */
  maxReminders: 6,
  /** Xabarda ko'rsatiladigan yetishmayotgan qismlar soni */
  maxGapsShown: 3,
  /** Shahar vaqti bilan [10:00, 21:00) — MK-3 bilan bir xil oyna */
  windowStartHour: 10,
  windowEndHour: 21,
} as const;

/** Yetishmayotgan qismni to'ldirish oynasini darhol ochadigan tugma (mavjud tahrirlash oqimi) */
function startCallback(venueId: string, gap: ProfileGap, pitchIds: readonly string[]): string {
  switch (gap) {
    case 'PHOTOS':
      return `cat:e:photos:${venueId}`;
    case 'LOCATION':
      return `cat:e:location:${venueId}`;
    case 'PITCH_DETAILS':
      // Bitta maydon bo'lsa — to'g'ridan-to'g'ri uning sozlamalari (format, qoplama)
      return pitchIds.length === 1 ? `cat:p:${pitchIds[0]}` : `cat:pitches:${venueId}`;
    case 'AMENITIES':
      return `cat:am:${venueId}`;
    case 'DESCRIPTION':
      return `cat:e:description:${venueId}`;
  }
}

/**
 * TZ AD-7: profili to'liq bo'lmagan tasdiqlangan stadion egasiga 10 kunda bir marta eslatma —
 * nima yetishmasligi (muhimlik tartibida) va "▶️ ... boshlash" tugmasi. Profil to'lsa yoki
 * 6 ta eslatma yuborilgan bo'lsa — to'xtaydi. Holat Redis'da: `{count, last}` (soat — `Clock`).
 * Interval — `MARKETING_TICK_SECONDS` (0 — o'chiq; testlar `run()`ni o'zi chaqiradi).
 */
@Injectable()
export class ProfileReminder implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #logger = new Logger(ProfileReminder.name);
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(
    private readonly catalog: CatalogQueries,
    private readonly identity: IdentityQueries,
    private readonly messenger: TelegramMessenger,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.config.get('MARKETING_TICK_SECONDS', { infer: true });
    if (seconds > 0) this.#timer = setInterval(() => void this.run(), seconds * 1000);
  }

  onApplicationShutdown(): void {
    if (this.#timer) clearInterval(this.#timer);
  }

  /** @returns yuborilgan eslatmalar soni */
  async run(): Promise<number> {
    if (this.#running) return 0;
    this.#running = true;
    let sent = 0;
    try {
      const now = this.clock.now();
      const zones = new Map<string, string>();
      for (const venue of await this.catalog.approvedVenues()) {
        try {
          let tz = zones.get(venue.cityId);
          if (!tz) {
            tz = await this.catalog.timeZoneOf(venue.cityId);
            zones.set(venue.cityId, tz);
          }
          if (await this.remind(venue, now, tz)) sent++;
        } catch (error) {
          this.#logger.warn({ err: error, venueId: venue.id }, 'Profile reminder skipped');
        }
      }
    } catch (error) {
      this.#logger.error({ err: error }, 'Profile reminder failed');
    } finally {
      this.#running = false;
    }
    return sent;
  }

  private async remind(venue: Venue, now: Date, timeZone: string): Promise<boolean> {
    const gaps = venue.profileGaps();
    if (gaps.length === 0) return false;
    if (!venue.approvedAt || now.getTime() - venue.approvedAt.getTime() < PROFILE_REMINDER.graceMs)
      return false;
    const hour = zonedParts(now, timeZone).hour;
    if (hour < PROFILE_REMINDER.windowStartHour || hour >= PROFILE_REMINDER.windowEndHour)
      return false;

    // Bir nechta instansiya bir vaqtda ishlasa — stadion bo'yicha qisqa qulf
    const lock = `venue:fill:lock:${venue.id}`;
    if ((await this.redis.set(lock, '1', 'EX', 300, 'NX')) !== 'OK') return false;
    try {
      const key = `venue:fill:${venue.id}`;
      const state = await this.redis.hgetall(key);
      const count = Number(state.count ?? 0);
      const last = Number(state.last ?? 0);
      if (count >= PROFILE_REMINDER.maxReminders) return false;
      if (last && now.getTime() - last < PROFILE_REMINDER.intervalMs) return false;

      const owner = await this.identity.contactOf(venue.ownerId);
      if (!owner || owner.botBlocked) return false;

      const m = catalogMessages[owner.language];
      const lines = gaps
        .slice(0, PROFILE_REMINDER.maxGapsShown)
        .map((g) => m.gapLine(g, PROFILE_GAP_POINTS[g]))
        .join('\n');
      const [first] = gaps as [ProfileGap];
      const pitchIds =
        first === 'PITCH_DETAILS'
          ? ((await this.catalog.venueCard(venue.id))?.pitches.map((p) => p.id) ?? [])
          : [];
      const kb = new InlineKeyboard()
        .text(m.btnStartWith(first), startCallback(venue.id, first, pitchIds))
        .row()
        .text(m.btnVenuePage, `cat:v:${venue.id}`);

      await this.redis
        .multi()
        .hset(key, { count: count + 1, last: now.getTime() })
        .expire(key, 365 * 86_400)
        .exec();
      await this.messenger.send(
        owner.telegramId,
        m.profileReminder(venue.name, venue.completeness(), lines),
        kb,
      );
      return true;
    } finally {
      await this.redis.del(lock);
    }
  }
}
