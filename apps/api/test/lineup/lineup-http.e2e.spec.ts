import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  lineupAlertsSchema,
  lineupDtoSchema,
  lineupFeedResponseSchema,
  myLineupsResponseSchema,
  type TokenPair,
} from '@polya/contracts';
import { addDays, localizedText, Money, zonedParts, zonedToUtc } from '@polya/shared-kernel';
import type { Connection } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BookingService } from '../../src/modules/booking/index.js';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { GeographyAdminService } from '../../src/modules/geography/index.js';
import { OpeningHours } from '../../src/modules/scheduling/index.js';
import { type ApiCall, createTestBot, TelegramUserSim } from '../support/telegram-sim.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';
import { bearer, WEB_TEST_BOT_TOKEN, webLogin } from '../support/web-auth.js';

const TZ = 'Asia/Tashkent';
const OWNER = 993_001;
const ALI = 993_002;
const VALI = 993_003;

describe('Lineups REST (e2e): TZ LU-15 — bot bilan bir xil use case va xabarnomalar', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let db: Connection;
  let ali: TokenPair;
  let vali: TokenPair;
  let cityId: string;
  let bookingId: string;
  let code: string;
  const ids: Record<number, string> = {};
  const day = addDays(zonedParts(new Date(), TZ).date, 1);

  const call = (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    tokens: TokenPair,
    payload?: object,
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: bearer(tokens),
      ...(payload ? { payload } : {}),
    });
  const sentTo = (chatId: number, from: number) =>
    calls
      .slice(from)
      .filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId)
      .map((c) => String(c.payload.text));

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      {
        MONGO_URI: infra.mongoUri,
        REDIS_URL: infra.redisUrl,
        TELEGRAM_BOT_TOKEN: WEB_TEST_BOT_TOKEN,
      },
      { bot: test.bot },
    );
    db = app.get<Connection>(getConnectionToken());
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    cityId = city.id;
    for (const [id, phone] of [
      [OWNER, '998901140001'],
      [ALI, '998901140002'],
      [VALI, '998901140003'],
    ] as const) {
      const sim = new TelegramUserSim(test.bot, calls, id);
      await sim.send('/start');
      await sim.shareContact(phone);
      ids[id] = String((await db.collection('users').findOne({ telegramId: id }))?._id);
    }
    await db
      .collection('users')
      .updateOne({ telegramId: OWNER }, { $set: { roles: ['PLAYER', 'OWNER'] } });
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: { userId: ids[OWNER] as string, roles: ['OWNER'], phone: '+998901140001', cityId },
      name: 'Web Arena',
      landmarkText: '7-maktab yonida',
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(150_000),
    });
    if (!r.ok) throw new Error(r.error);
    await app
      .get(VenueManagementService)
      .approve(
        { userId: 'a'.repeat(24), roles: ['ADMIN'], phone: null, cityId: null },
        r.value.venue.id as VenueId,
      );
    const bookings = app.get(BookingService);
    const b = await bookings.request(
      { userId: ids[ALI] as string, roles: ['PLAYER'], phone: '+998901140002' },
      { pitchId: r.value.pitch.id, start: zonedToUtc(day, 19, TZ), hours: 1 },
    );
    if (!b.ok) throw new Error(b.error);
    await bookings.confirm(
      { userId: ids[OWNER] as string, roles: ['OWNER'], phone: null },
      b.value.booking.id,
    );
    bookingId = b.value.booking.id;
    ali = await webLogin(app, ALI);
    vali = await webLogin(app, VALI);
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('POST /lineups opens an ad for own confirmed booking; validation and rules map to codes', async () => {
    expect((await call('POST', '/lineups', ali, { bookingId, needed: 11 })).statusCode).toBe(400);
    const foreign = await call('POST', '/lineups', vali, { bookingId, needed: 2 });
    expect(foreign.statusCode).toBe(422);
    expect(foreign.json().code).toBe('NOT_ELIGIBLE');

    const res = await call('POST', '/lineups', ali, {
      bookingId,
      needed: 2,
      level: 'MEDIUM',
      costPerPerson: 30_000,
      note: 'Forma oq',
    });
    expect(res.statusCode).toBe(201);
    const dto = lineupDtoSchema.parse(res.json());
    expect(dto).toMatchObject({ needed: 2, seatsLeft: 2, isAuthor: true, requests: [] });
    code = dto.code;

    const again = await call('POST', '/lineups', ali, { bookingId, needed: 2 });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('ALREADY_OPEN');
  });

  it('GET /lineups lists the city feed for others; the author is excluded', async () => {
    const res = await call('GET', `/lineups?cityId=${cityId}&range=tomorrow`, vali);
    const feed = lineupFeedResponseSchema.parse(res.json());
    expect(feed.items.map((l) => l.code)).toEqual([code]);
    expect(feed.items[0]).toMatchObject({ isAuthor: false, requests: null, authorPhone: null });
    const own = lineupFeedResponseSchema.parse(
      (await call('GET', `/lineups?cityId=${cityId}`, ali)).json(),
    );
    expect(own.total).toBe(0);
  });

  it('POST /lineups/{code}/requests notifies the author in the bot (LU-6)', async () => {
    const from = calls.length;
    const res = await call('POST', `/lineups/${code}/requests`, vali, { size: 1 });
    expect(res.statusCode).toBe(201);
    expect(lineupDtoSchema.parse(res.json()).myRequest).toEqual({ status: 'PENDING', size: 1 });
    expect(sentTo(ALI, from)[0]).toContain("🤝 Yangi qo'shilish so'rovi");
    const own = await call('POST', `/lineups/${code}/requests`, ali, { size: 1 });
    expect(own.json().code).toBe('OWN_LINEUP');
  });

  it('accept: only the author; phones are exchanged only after acceptance (LU-7)', async () => {
    const forbidden = await call('POST', `/lineups/${code}/requests/${ids[VALI]}/accept`, vali);
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().code).toBe('FORBIDDEN');

    const pending = lineupDtoSchema.parse((await call('GET', `/lineups/${code}`, ali)).json());
    expect(pending.requests?.[0]).toMatchObject({ status: 'PENDING', phone: null });

    const from = calls.length;
    const res = await call('POST', `/lineups/${code}/requests/${ids[VALI]}/accept`, ali);
    expect(res.statusCode).toBe(200);
    const dto = lineupDtoSchema.parse(res.json());
    expect(dto.requests?.[0]).toMatchObject({ status: 'ACCEPTED', phone: '+998 90 114 00 03' });
    expect(sentTo(VALI, from)[0]).toContain('+998 90 114 00 02');

    const joinerView = lineupDtoSchema.parse((await call('GET', `/lineups/${code}`, vali)).json());
    expect(joinerView.authorPhone).toBe('+998 90 114 00 02');
  });

  it('PATCH /lineups/{code} (LU-10): needed = accepted fills the ad, raising it reopens', async () => {
    expect(
      (await call('PATCH', `/lineups/${code}`, ali, { needed: 1, note: 'Tez keling' })).json()
        .status,
    ).toBe('FULL');
    const raised = await call('PATCH', `/lineups/${code}`, ali, { needed: 2 });
    expect(raised.json()).toMatchObject({ status: 'OPEN', note: 'Tez keling' });
    const byJoiner = await call('PATCH', `/lineups/${code}`, vali, { needed: 3 });
    expect(byJoiner.json().code).toBe('FORBIDDEN');
  });

  it('GET /me/lineups and leave: the joiner leaves and the author is told (LU-9)', async () => {
    const mine = myLineupsResponseSchema.parse((await call('GET', '/me/lineups', vali)).json());
    expect(mine.joined.map((l) => l.code)).toEqual([code]);
    const from = calls.length;
    const res = await call('POST', `/lineups/${code}/leave`, vali);
    expect(res.statusCode).toBe(200);
    expect(sentTo(ALI, from)[0]).toContain("o'yindan chiqdi");
  });

  it('LU-13: alerts are off by default and can be switched on', async () => {
    expect(lineupAlertsSchema.parse((await call('GET', '/me/lineup-alerts', vali)).json())).toEqual(
      {
        enabled: false,
      },
    );
    await call('POST', '/me/lineup-alerts', vali, { enabled: true });
    expect((await call('GET', '/me/lineup-alerts', vali)).json()).toEqual({ enabled: true });
  });

  it('close and unknown codes', async () => {
    expect((await call('POST', `/lineups/${code}/close`, ali)).json().status).toBe('CLOSED');
    const missing = await call('GET', '/lineups/LU-0000000', ali);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('LINEUP_NOT_FOUND');
  });
});
