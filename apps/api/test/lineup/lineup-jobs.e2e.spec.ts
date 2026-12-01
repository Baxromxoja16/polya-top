import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  addDays,
  FixedClock,
  localizedText,
  Money,
  zonedParts,
  zonedToUtc,
} from '@polya/shared-kernel';
import type { Connection } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BookingService } from '../../src/modules/booking/index.js';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { GeographyAdminService } from '../../src/modules/geography/index.js';
import {
  type Lineup,
  LineupNotifier,
  LineupService,
  LineupSweeper,
} from '../../src/modules/lineup/index.js';
import { OpeningHours } from '../../src/modules/scheduling/index.js';
import {
  type ApiCall,
  buttons,
  createTestBot,
  TelegramUserSim,
  texts,
} from '../support/telegram-sim.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const TZ = 'Asia/Tashkent';
const ADMIN = 992_000;
const OWNER = 992_001;
const AUTHOR = 992_002;
const P = [992_010, 992_011, 992_012, 992_013, 992_014, 992_015, 992_016];

describe('Lineup jobs (e2e): LU-8, LU-11, LU-13, LU-14, EC-L4, EC-L14, EC-L16', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let db: Connection;
  let lineups: LineupService;
  let bookings: BookingService;
  let sweeper: LineupSweeper;
  let pitchId: string;
  const users: Record<number, TelegramUserSim> = {};
  const ids: Record<number, string> = {};
  const today = zonedParts(new Date(), TZ).date;
  const day = addDays(today, 1);
  // Shahar vaqti bilan bugun 10:00 — "Odam kerak" oynasi ichida
  const clock = new FixedClock(zonedToUtc(today, 10, TZ));
  const to = (chatId: number, out: ApiCall[]) =>
    out.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId);
  const actor = (tg: number) => ({
    userId: ids[tg] as string,
    roles: ['PLAYER'],
    phone: `+99890130${String(tg % 10_000).padStart(4, '0')}`,
  });
  /** Har bir chaqiriqdan keyingi yangi API chaqiruvlari */
  const since = async (fn: () => Promise<unknown>) => {
    const start = calls.length;
    await fn();
    return calls.slice(start);
  };

  const openFor = async (tg: number, hour: number, needed = 3): Promise<Lineup> => {
    const b = await bookings.request(actor(tg), {
      pitchId,
      start: zonedToUtc(day, hour, TZ),
      hours: 1,
    });
    if (!b.ok) throw new Error(b.error);
    await bookings.confirm(
      { userId: ids[OWNER] as string, roles: ['OWNER'], phone: null },
      b.value.booking.id,
    );
    const r = await lineups.open(actor(tg), { bookingId: b.value.booking.id, needed });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      {
        MONGO_URI: infra.mongoUri,
        REDIS_URL: infra.redisUrl,
        ADMIN_TELEGRAM_IDS: String(ADMIN),
      },
      { bot: test.bot, clock },
    );
    db = app.get<Connection>(getConnectionToken());
    lineups = app.get(LineupService);
    bookings = app.get(BookingService);
    sweeper = app.get(LineupSweeper);
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    for (const tg of [ADMIN, OWNER, AUTHOR, ...P]) {
      users[tg] = new TelegramUserSim(test.bot, calls, tg, {
        first_name: `U${tg % 1000}`,
        language_code: 'uz',
      });
      await users[tg].send('/start');
      await users[tg].shareContact(`99890130${String(tg % 10_000).padStart(4, '0')}`);
      ids[tg] = String((await db.collection('users').findOne({ telegramId: tg }))?._id);
    }
    await db
      .collection('users')
      .updateOne({ telegramId: OWNER }, { $set: { roles: ['PLAYER', 'OWNER'] } });
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: {
        userId: ids[OWNER] as string,
        roles: ['OWNER'],
        phone: '+998901302001',
        cityId: city.id,
      },
      name: 'Arena',
      landmarkText: 'Markaz, bozor yonida',
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(150_000),
    });
    if (!r.ok) throw new Error(r.error);
    pitchId = r.value.pitch.id;
    await app
      .get(VenueManagementService)
      .approve(
        { userId: 'x', roles: ['ADMIN'], phone: null, cityId: null },
        r.value.venue.id as VenueId,
      );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('LU-13: the toggle is off by default and is switched from settings', async () => {
    const u = users[P[0] as number] as TelegramUserSim;
    let out = await u.press('lu:al:s');
    expect(texts(out)[0]).toContain("o'chirilgan");
    expect(buttons(out)).toContain('lu:al:on');
    out = await u.press('lu:al:on');
    expect(texts(out).at(-1)).toContain('yoqilgan ✅');
    await users[P[1] as number]?.press('lu:al:on');
  });

  it('LU-13: a new ad goes only to subscribers, not to the author or non-subscribers', async () => {
    await users[AUTHOR]?.press('lu:al:on');
    const lineup = await openFor(AUTHOR, 18);
    const out = await since(() => app.get(LineupNotifier).sendAlerts(lineup));
    const recipients = out.filter((c) => c.method === 'sendMessage').map((c) => c.payload.chat_id);
    expect(recipients.sort()).toEqual([P[0], P[1]].sort());
    expect(to(P[0] as number, out)[0]?.payload.text).toContain("🔔 Yangi e'lon — odam kerak!");
    expect(buttons(to(P[0] as number, out))).toEqual([`lu:j:${lineup.id}`, 'lu:al:x']);
    await lineups.close(actor(AUTHOR), lineup.id); // LU-1: muallifda ko'pi bilan 2 ta faol e'lon
  });

  it('EC-L16: at most 5 alerts a day; the 6th is not sent', async () => {
    const notifier = app.get(LineupNotifier);
    let sentToP1 = 1; // oldingi testdagi
    for (const [i, hour] of [9, 10, 11, 12, 13].entries()) {
      const lineup = await openFor(P[2 + (i % 4)] as number, hour, 2);
      const out = await since(() => notifier.sendAlerts(lineup));
      sentToP1 += to(P[1] as number, out).length;
    }
    expect(sentToP1).toBe(5);
  });

  it('LU-13: nothing is sent at night (22:00–08:00) and it is not postponed', async () => {
    const saved = clock.now();
    clock.set(zonedToUtc(today, 23, TZ));
    const lineup = await openFor(P[6] as number, 20, 2);
    const out = await since(() => app.get(LineupNotifier).sendAlerts(lineup));
    expect(out.filter((c) => c.method === 'sendMessage')).toEqual([]);
    clock.set(saved);
  });

  it('opting out from the alert itself removes the buttons', async () => {
    const out = await users[P[0] as number]?.press('lu:al:x');
    expect(out?.some((c) => c.method === 'editMessageReplyMarkup')).toBe(true);
    const screen = await users[P[0] as number]?.press('lu:al:s');
    expect(texts(screen ?? [])[0]).toContain("o'chirilgan");
  });

  it('EC-L4: a cancelled booking cancels the ad on the next sweep; everyone is told', async () => {
    const lineup = await openFor(AUTHOR, 14);
    await lineups.requestJoin(actor(P[0] as number), lineup.id, 1);
    await lineups.requestJoin(actor(P[1] as number), lineup.id, 1);
    await lineups.accept(actor(AUTHOR), lineup.id, ids[P[0] as number] as string);
    await bookings.cancelByPlayer(actor(AUTHOR), lineup.bookingId);

    const out = await since(() => sweeper.run());
    expect((await lineups.byId(lineup.id))?.status).toBe('CANCELLED');
    expect(to(P[0] as number, out)[0]?.payload.text).toContain("o'yin bekor qilindi");
    expect(to(P[1] as number, out)[0]?.payload.text).toContain("o'yin bekor qilindi");
    // Takror ishga tushirish — yangi xabar yo'q
    expect((await since(() => sweeper.run())).filter((c) => c.method === 'sendMessage')).toEqual(
      [],
    );
  });

  it('LU-8: after 2 hours without an answer the author gets one reminder with buttons', async () => {
    const lineup = await openFor(AUTHOR, 15);
    await lineups.requestJoin(actor(P[3] as number), lineup.id, 1);
    const saved = clock.now();
    clock.set(new Date(saved.getTime() + 2 * 3_600_000 + 1000));
    const out = await since(() => sweeper.run());
    const reminder = to(AUTHOR, out)[0];
    expect(reminder?.payload.text).toContain('2 soatdan beri javob kutyapti');
    expect(buttons([reminder as ApiCall])).toEqual([
      `lu:a:${lineup.id}:${ids[P[3] as number]}`,
      `lu:d:${lineup.id}:${ids[P[3] as number]}`,
    ]);
    expect(to(AUTHOR, await since(() => sweeper.run()))).toEqual([]);
    clock.set(saved);
    await lineups.close(actor(AUTHOR), lineup.id);
  });

  it('LU-8 / LU-11: pending requests expire 30 min before; the ad expires at start', async () => {
    const lineup = await openFor(AUTHOR, 16);
    await lineups.requestJoin(actor(P[4] as number), lineup.id, 1);
    const saved = clock.now();
    clock.set(new Date(lineup.range.start.getTime() - 30 * 60_000));
    const out = await since(() => sweeper.run());
    expect(to(P[4] as number, out)[0]?.payload.text).toContain("o'z vaqtida javob bermadi");
    clock.set(lineup.range.start);
    await sweeper.run();
    expect((await lineups.byId(lineup.id))?.status).toBe('EXPIRED');
    clock.set(saved);
  });

  it('LU-14 / EC-L14: blocking a user cancels their ads and drops their requests', async () => {
    const own = await openFor(P[5] as number, 19, 2);
    await lineups.requestJoin(actor(P[0] as number), own.id, 1);
    const other = await openFor(AUTHOR, 17, 2);
    await lineups.requestJoin(actor(P[5] as number), other.id, 1);
    await lineups.accept(actor(AUTHOR), other.id, ids[P[5] as number] as string);

    const out = await users[ADMIN]?.send(`/blockuser ${P[5]} | spam`);
    expect((await lineups.byId(own.id))?.status).toBe('CANCELLED');
    expect((await lineups.byId(other.id))?.accepted).toEqual([]);
    expect(to(P[0] as number, out ?? [])[0]?.payload.text).toContain("o'yin bekor qilindi");
    expect(to(AUTHOR, out ?? [])[0]?.payload.text).toContain("o'yindan chiqdi");
  });

  it('AD-4: /stats shows the ads line', async () => {
    const out = await users[ADMIN]?.send('/stats');
    expect(texts(out ?? [])[0]).toMatch(
      /🤝 E'lonlar \(7 kun\): \d+ · so'rov \d+ · ✅ qabul \d+ · to'lgan \d+%/,
    );
  });
});
