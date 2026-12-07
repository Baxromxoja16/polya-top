import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminActionResultSchema,
  adminAttentionSchema,
  adminBookingDetailSchema,
  adminBookingsPageSchema,
  adminCampaignsSchema,
  adminCitiesSchema,
  adminHeatmapSchema,
  adminLineupsPageSchema,
  adminOverviewSchema,
  adminOwnersPageSchema,
  adminReviewsPageSchema,
  adminStandingPageSchema,
  adminSubscriptionsPageSchema,
  adminTimeseriesSchema,
  adminUserDetailSchema,
  adminUsersPageSchema,
  adminVenueDetailSchema,
  adminVenuesPageSchema,
  problemDetailsSchema,
  type TokenPair,
  tokenPairSchema,
} from '@polya/contracts';
import { addDays, localizedText, Money, zonedParts, zonedToUtc } from '@polya/shared-kernel';
import { type Connection, Types } from 'mongoose';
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
const ADMIN = 8_700_001;
const OWNER = 8_700_002;
const ALI = 8_700_003;
const VALI = 8_700_004;
const APPLICANT = 8_700_005;

describe('Admin web panel (e2e): frontend TZ 2.1, 3, 4', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let db: Connection;
  let sims: Map<number, TelegramUserSim>;
  let admin: TokenPair;
  let ali: TokenPair;
  let vali: TokenPair;
  let arenaId: string;
  let pendingVenueId: string;
  let confirmedId: string;
  const day = addDays(zonedParts(new Date(), TZ).date, 2);
  const at = (hour: number) => zonedToUtc(day, hour, TZ).toISOString();
  let seq = 0;

  const get = (url: string, tokens: TokenPair | null = admin) =>
    app.inject({ method: 'GET', url: `/api/v1${url}`, headers: tokens ? bearer(tokens) : {} });
  const post = (url: string, payload: object = {}, tokens: TokenPair = admin) =>
    app.inject({ method: 'POST', url: `/api/v1${url}`, payload, headers: bearer(tokens) });
  const code = (res: { json: () => unknown }) => problemDetailsSchema.parse(res.json()).code;
  const userId = async (telegramId: number) =>
    String((await db.collection('users').findOne({ telegramId }))?._id);
  const request = async (tokens: TokenPair, pitchId: string, hour: number) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/bookings',
      payload: { pitchId, start: at(hour), hours: 1 },
      headers: { ...bearer(tokens), 'idempotency-key': `admin-e2e-${++seq}-${Date.now()}` },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { booking: { id: string } }).booking.id;
  };
  const messagesTo = (chatId: number) =>
    calls.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId);

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      {
        MONGO_URI: infra.mongoUri,
        REDIS_URL: infra.redisUrl,
        TELEGRAM_BOT_TOKEN: WEB_TEST_BOT_TOKEN,
        ADMIN_TELEGRAM_IDS: String(ADMIN),
        WEB_APP_URL: 'https://admin.polya.test',
      },
      { bot: test.bot },
    );
    db = app.get<Connection>(getConnectionToken());
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    sims = new Map();
    for (const [id, phone] of [
      [ADMIN, '998901130001'],
      [OWNER, '998901130002'],
      [ALI, '998901130003'],
      [VALI, '998901130004'],
      [APPLICANT, '998901130005'],
    ] as const) {
      const sim = new TelegramUserSim(test.bot, calls, id);
      sims.set(id, sim);
      await sim.send('/start');
      await sim.shareContact(phone);
    }
    await db
      .collection('users')
      .updateOne({ telegramId: OWNER }, { $set: { roles: ['PLAYER', 'OWNER'] } });
    const register = async (telegramId: number, name: string) => {
      const doc = await db.collection('users').findOne({ telegramId });
      const r = await app.get(RegisterVenueUseCase).execute({
        actor: {
          userId: String(doc?._id),
          roles: doc?.roles ?? [],
          phone: doc?.phone,
          cityId: city.id,
        },
        name,
        landmarkText: '7-maktab yonida',
        hours: OpeningHours.of(8, 0),
        pricePerHour: Money.of(150_000),
        // Ariza beruvchi (hali OWNER emas) — bot oqimidagi kabi
        asApplicant: !doc?.roles?.includes('OWNER'),
      });
      if (!r.ok) throw new Error(r.error);
      return r.value;
    };
    const arena = await register(OWNER, 'Admin Arena');
    arenaId = arena.venue.id;
    await app
      .get(VenueManagementService)
      .approve(
        { userId: 'a'.repeat(24), roles: ['ADMIN'], phone: null, cityId: null },
        arena.venue.id as VenueId,
      );
    pendingVenueId = (await register(APPLICANT, 'Kutayotgan Polya')).venue.id;

    ali = await webLogin(app, ALI);
    vali = await webLogin(app, VALI);

    // So'rovlar: biri tasdiqlanadi, biri rad etiladi, biri javobsiz qoladi (muddati o'tadi)
    const pitchId = arena.pitch.id;
    confirmedId = await request(ali, pitchId, 10);
    const rejectedId = await request(vali, pitchId, 12);
    const expiredId = await request(ali, pitchId, 14);
    const ownerActor = { userId: await userId(OWNER), roles: ['OWNER'], phone: null };
    expect((await app.get(BookingService).confirm(ownerActor, confirmedId)).ok).toBe(true);
    expect((await app.get(BookingService).reject(ownerActor, rejectedId, 'band')).ok).toBe(true);
    // BK-3f: muddat fon jarayonida o'tadi — shu holatni bazada hosil qilamiz
    await db.collection('bookings').updateOne({ _id: new Types.ObjectId(expiredId) }, {
      $set: { status: 'EXPIRED', activeKey: null },
      $push: { history: { at: new Date(), from: 'PENDING', to: 'EXPIRED', by: null, note: null } },
    } as object);
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('signs an admin in with a one-time code from the bot (/web), only once', async () => {
    const replies = await sims.get(ADMIN)?.send('/web');
    const text = String(replies?.find((c) => c.method === 'sendMessage')?.payload.text ?? '');
    const loginCode = /Kod: ([0-9A-Z-]+)/.exec(text)?.[1];
    expect(loginCode).toBeDefined();
    expect(text).toContain('https://admin.polya.test/auth/callback?code=');

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/code',
      payload: { code: loginCode?.toLowerCase() },
    });
    expect(res.statusCode).toBe(200);
    admin = tokenPairSchema.parse(res.json());

    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/code',
      payload: { code: loginCode },
    });
    expect(again.statusCode).toBe(401);
    expect(code(again)).toBe('LOGIN_CODE_INVALID');
  });

  it('/web is not offered to non-admins', async () => {
    const replies = await sims.get(ALI)?.send('/web');
    const text = replies?.map((c) => String(c.payload.text ?? '')).join('\n') ?? '';
    expect(text).not.toContain('Kod:');
  });

  it('admin API: 401 without a token, 403 FORBIDDEN for non-admins', async () => {
    expect((await get('/admin/overview', null)).statusCode).toBe(401);
    const res = await get('/admin/overview', ali);
    expect(res.statusCode).toBe(403);
    expect(code(res)).toBe('FORBIDDEN');
  });

  it('overview: request funnel, games and platform counts', async () => {
    const res = await get('/admin/overview');
    expect(res.statusCode).toBe(200);
    const o = adminOverviewSchema.parse(res.json());
    expect(o.requests).toMatchObject({
      requests: 3,
      confirmed: 1,
      rejectedByOwner: 1,
      expired: 1,
      pending: 0,
      responseRate: 66.7,
      ignoreRate: 33.3,
      conversion: 33.3,
    });
    expect(o.requests.responseMinutes.median).not.toBeNull();
    expect(o.users).toMatchObject({ total: 5, withPhone: 5 });
    expect(o.venues.byStatus).toMatchObject({ APPROVED: 1, PENDING_REVIEW: 1 });
    expect(o.venues.premium).toBe(1); // asoschi trial (Q16)

    const future = adminOverviewSchema.parse(
      (await get(`/admin/overview?from=${day}&to=${day}`)).json(),
    );
    expect(future.games).toMatchObject({ total: 1, byOrigin: { REQUEST: 1 }, revenue: 150_000 });
    expect(code(await get('/admin/overview?from=2026-02-30'))).toBe('VALIDATION_FAILED');
    expect(code(await get('/admin/overview?from=2024-01-01&to=2026-01-01'))).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('owners and venues: who answers requests and who ignores them', async () => {
    const owners = adminOwnersPageSchema.parse((await get('/admin/owners')).json());
    const owner = owners.items.find((r) => r.owner.telegramId === OWNER);
    expect(owner).toMatchObject({ venues: 1, pendingNow: 0 });
    expect(owner?.requests).toMatchObject({ requests: 3, expired: 1, ignoreRate: 33.3 });

    const venues = adminVenuesPageSchema.parse((await get('/admin/venues?sort=requests')).json());
    expect(venues.total).toBe(2);
    expect(venues.items[0]).toMatchObject({
      name: 'Admin Arena',
      plan: 'PREMIUM',
      pitches: 1,
      requests: { requests: 3, confirmed: 1 },
    });
    const pending = adminVenuesPageSchema.parse(
      (await get('/admin/venues?status=PENDING_REVIEW')).json(),
    );
    expect(pending.items.map((v) => v.id)).toEqual([pendingVenueId]);

    const detail = adminVenueDetailSchema.parse((await get(`/admin/venues/${arenaId}`)).json());
    expect(detail).toMatchObject({ futureActiveBookings: 1, timeZone: TZ });
    expect(detail.subscriptionHistory[0]).toMatchObject({
      plan: 'PREMIUM',
      source: 'FOUNDER_TRIAL',
    });
    expect(code(await get(`/admin/venues/${'f'.repeat(24)}`))).toBe('VENUE_NOT_FOUND');
  });

  it('bookings: filters, response time and full audit history', async () => {
    const page = adminBookingsPageSchema.parse(
      (await get('/admin/bookings?status=CONFIRMED,EXPIRED&sort=createdAt&order=asc')).json(),
    );
    expect(page.items.map((b) => b.status)).toEqual(['CONFIRMED', 'EXPIRED']);
    expect(page.items[0]?.responseMinutes).not.toBeNull();
    expect(page.items[0]?.player?.telegramId).toBe(ALI);

    const detail = adminBookingDetailSchema.parse(
      (await get(`/admin/bookings/${confirmedId}`)).json(),
    );
    expect(detail.history.map((h) => [h.to, h.actorRole])).toEqual([
      ['PENDING', 'PLAYER'],
      ['CONFIRMED', 'OWNER'],
    ]);
    expect(detail.decidedBy?.telegramId).toBe(OWNER);

    const byCode = adminBookingsPageSchema.parse(
      (await get(`/admin/bookings?q=${detail.code}&allTime=true`)).json(),
    );
    expect(byCode.items.map((b) => b.id)).toEqual([confirmedId]);
  });

  it('timeseries, heatmap and the "needs attention" lists', async () => {
    const series = adminTimeseriesSchema.parse((await get('/admin/timeseries')).json());
    expect(series.points).toHaveLength(30);
    expect(series.points.reduce((s, p) => s + p.requests, 0)).toBe(3);
    expect(series.points.reduce((s, p) => s + p.newUsers, 0)).toBe(5);

    const heat = adminHeatmapSchema.parse(
      (await get(`/admin/heatmap?from=${day}&to=${day}`)).json(),
    );
    expect(heat.cells).toEqual([expect.objectContaining({ hour: 10, games: 1 })]);

    const attention = adminAttentionSchema.parse((await get('/admin/attention')).json());
    expect(attention.pendingVenues.map((v) => v.venue.id)).toEqual([pendingVenueId]);
    expect(attention.slowOwners.map((o) => o.owner.telegramId)).toEqual([OWNER]);
  });

  it('users, cities and the remaining lists answer with the documented shapes', async () => {
    const users = adminUsersPageSchema.parse((await get('/admin/users?q=998901130003')).json());
    expect(users.items.map((u) => u.telegramId)).toEqual([ALI]);
    const user = adminUserDetailSchema.parse(
      (await get(`/admin/users/${users.items[0]?.id}`)).json(),
    );
    expect(user.asPlayer).toMatchObject({ requests: 2, confirmed: 1, expired: 1 });
    expect(adminUsersPageSchema.parse((await get('/admin/users?role=ADMIN')).json()).total).toBe(1);

    const cities = adminCitiesSchema.parse((await get('/admin/cities')).json());
    expect(cities[0]).toMatchObject({ users: 5, venues: { APPROVED: 1, PENDING_REVIEW: 1 } });
    const subs = adminSubscriptionsPageSchema.parse(
      (await get('/admin/subscriptions?state=active')).json(),
    );
    expect(subs.items.map((s) => s.venue.id)).toEqual([arenaId]);
    adminCampaignsSchema.parse((await get('/admin/campaigns')).json());
    adminReviewsPageSchema.parse((await get('/admin/reviews?queue=true')).json());
    adminStandingPageSchema.parse((await get('/admin/standing')).json());
    adminLineupsPageSchema.parse((await get('/admin/lineups')).json());
  });

  it('approves an application from the web: OWNER role + bot message, once', async () => {
    const before = messagesTo(APPLICANT).length;
    const res = await post(`/admin/venues/${pendingVenueId}/approve`);
    expect(res.statusCode).toBe(200);
    expect(adminActionResultSchema.parse(res.json())).toMatchObject({
      ok: true,
      becameOwner: true,
    });
    expect(messagesTo(APPLICANT).length).toBe(before + 1);
    const again = await post(`/admin/venues/${pendingVenueId}/approve`);
    expect(again.statusCode).toBe(409);
    expect(code(again)).toBe('ALREADY_HANDLED');
  });

  it('blocks and unblocks users and venues with the bot use cases', async () => {
    const valiId = await userId(VALI);
    const blocked = await post(`/admin/users/${valiId}/block`, { reason: 'spam' });
    expect(blocked.statusCode).toBe(200);
    expect(code(await post(`/admin/users/${valiId}/block`, { reason: 'spam' }))).toBe('NO_CHANGE');
    expect(code(await post(`/admin/users/${await userId(ADMIN)}/block`, { reason: 'x' }))).toBe(
      'IS_ADMIN',
    );
    expect((await post(`/admin/users/${valiId}/unblock`)).statusCode).toBe(200);

    const venue = await post(`/admin/venues/${arenaId}/block`, { reason: "ta'mir" });
    expect(adminActionResultSchema.parse(venue.json())).toMatchObject({ cancelledBookings: 1 });
    // EC-B10: o'yinchiga sabab bilan xabar boradi
    expect(messagesTo(ALI).some((c) => String(c.payload.text).includes("ta'mir"))).toBe(true);
    expect((await post(`/admin/venues/${arenaId}/unblock`)).statusCode).toBe(200);

    const premium = await post(`/admin/venues/${arenaId}/premium`, { days: 30 });
    expect(adminActionResultSchema.parse(premium.json()).premiumUntil).not.toBeNull();
    expect(code(await post(`/admin/venues/${arenaId}/premium`, { days: 0 }))).toBe(
      'VALIDATION_FAILED',
    );
  });
});
