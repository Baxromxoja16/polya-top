import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  addDays,
  FixedClock,
  localizedText,
  Money,
  zonedParts,
  zonedToUtc,
} from '@polya/shared-kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BookingActor, BookingService } from '../../src/modules/booking/index.js';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { GeographyAdminService } from '../../src/modules/geography/index.js';
import { type Lineup, LineupService } from '../../src/modules/lineup/index.js';
import { OpeningHours } from '../../src/modules/scheduling/index.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const TZ = 'Asia/Tashkent';
const hex = (n: number) => n.toString(16).padStart(24, '0');
const actor = (n: number, roles = ['PLAYER']): BookingActor => ({
  userId: hex(n),
  roles,
  phone: `+99890200${String(n).padStart(4, '0')}`,
});

describe('LineupService (e2e): TZ 4.10, LU-1…LU-11, EC-L1…EC-L15', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let lineups: LineupService;
  let bookings: BookingService;
  const clock = new FixedClock(new Date());
  const tomorrow = addDays(zonedParts(clock.now(), TZ).date, 1);
  let cityId: string;
  const pitches: string[] = [];

  /** Tasdiqlangan bandlov: `pitch` maydonida ertaga `hour` da */
  const confirmed = async (who: BookingActor, hour: number, pitch = 0) => {
    const owner = actor(1 + pitch, ['OWNER']);
    const r = await bookings.request(who, {
      pitchId: pitches[pitch] as string,
      start: zonedToUtc(tomorrow, hour, TZ),
      hours: 1,
    });
    if (!r.ok) throw new Error(r.error);
    const c = await bookings.confirm(owner, r.value.booking.id);
    if (!c.ok) throw new Error(c.error);
    return r.value.booking.id;
  };

  const openLineup = async (who: BookingActor, hour: number, needed = 3, pitch = 0) => {
    const bookingId = await confirmed(who, hour, pitch);
    const r = await lineups.open(who, { bookingId, needed });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

  const join = async (n: number, lineup: Lineup, size = 1) => {
    const r = await lineups.requestJoin(actor(n), lineup.id, size);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

  beforeAll(async () => {
    infra = await startInfra();
    app = await createTestApp({ MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl }, { clock });
    lineups = app.get(LineupService);
    bookings = app.get(BookingService);
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    cityId = city.id;
    for (const [n, name] of [
      [1, 'Arena'],
      [2, 'Olimp'],
    ] as const) {
      const r = await app.get(RegisterVenueUseCase).execute({
        actor: { ...actor(n, ['OWNER']), cityId: city.id },
        name,
        landmarkText: 'Markaz, bozor yonida',
        hours: OpeningHours.of(8, 0),
        pricePerHour: Money.of(150_000),
      });
      if (!r.ok) throw new Error(r.error);
      pitches.push(r.value.pitch.id);
      await app
        .get(VenueManagementService)
        .approve(
          { userId: 'x', roles: ['ADMIN'], phone: null, cityId: null },
          r.value.venue.id as VenueId,
        );
    }
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('LU-1: only the booking owner opens; one active lineup per booking, even in parallel', async () => {
    const bookingId = await confirmed(actor(10), 10);
    expect(await lineups.open(actor(11), { bookingId, needed: 2 })).toEqual({
      ok: false,
      error: 'NOT_ELIGIBLE',
    });
    expect((await lineups.eligibleBookings(actor(10))).map((e) => e.booking.id)).toContain(
      bookingId,
    );

    const results = await Promise.all(
      Array.from({ length: 5 }, () => lineups.open(actor(10), { bookingId, needed: 2 })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error)).toEqual(
      Array(4).fill('ALREADY_OPEN'),
    );
    expect(await lineups.eligibleBookings(actor(10))).toEqual([]);
  });

  it('EC-L17: a note with a phone number or a link is rejected', async () => {
    const bookingId = await confirmed(actor(12), 11);
    expect(
      await lineups.open(actor(12), { bookingId, needed: 2, note: 'Yozing +998 90 123 45 67' }),
    ).toEqual({ ok: false, error: 'INVALID_NOTE' });
    expect(await lineups.open(actor(12), { bookingId, needed: 11 })).toEqual({
      ok: false,
      error: 'INVALID',
    });
  });

  it('LU-4: the feed shows open lineups of the city to others, filtered by day', async () => {
    const lineup = await openLineup(actor(13), 12);
    const page = { limit: 50, offset: 0 };
    const other = { userId: hex(99), cityId, timeZone: TZ };
    const codes = async (range: 'TODAY' | 'TOMORROW' | 'ALL', viewer = other) =>
      (await lineups.feed(viewer, range, page)).items.map((l) => l.code);

    expect(await codes('ALL')).toContain(lineup.code);
    expect(await codes('TOMORROW')).toContain(lineup.code);
    expect(await codes('TODAY')).not.toContain(lineup.code);
    expect(await codes('ALL', { ...other, userId: hex(13) })).not.toContain(lineup.code);
    expect((await lineups.byCode(lineup.code))?.id).toBe(lineup.id);
  });

  it('LU-5: phone required, own lineup refused, double tap keeps one request (EC-B2)', async () => {
    const lineup = await openLineup(actor(14), 13);
    expect(await lineups.requestJoin({ ...actor(40), phone: null }, lineup.id, 1)).toEqual({
      ok: false,
      error: 'PHONE_REQUIRED',
    });
    expect(await lineups.requestJoin(actor(14), lineup.id, 1)).toEqual({
      ok: false,
      error: 'OWN_LINEUP',
    });
    const [a, b] = await Promise.all([
      lineups.requestJoin(actor(40), lineup.id, 1),
      lineups.requestJoin(actor(40), lineup.id, 1),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect((await lineups.byId(lineup.id))?.pending).toHaveLength(1);
  });

  it('parallel join requests from different players are all kept (optimistic retry)', async () => {
    const lineup = await openLineup(actor(15), 14, 10);
    const results = await Promise.all(
      [41, 42, 43, 44, 45, 46].map((n) => lineups.requestJoin(actor(n), lineup.id, 1)),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect((await lineups.byId(lineup.id))?.pending).toHaveLength(6);
  });

  it('EC-L1: accepting many requests in parallel never exceeds the seats', async () => {
    const lineup = await openLineup(actor(16), 15, 2);
    const players = [50, 51, 52, 53, 54];
    for (const n of players) await join(n, lineup);
    const results = await Promise.all(
      players.map((n) => lineups.accept(actor(16), lineup.id, hex(n))),
    );
    const fresh = await lineups.byId(lineup.id);
    expect(fresh?.status).toBe('FULL');
    expect(fresh?.accepted).toHaveLength(2);
    expect(fresh?.requests.filter((r) => r.declineReason === 'FULL')).toHaveLength(3);
    // Har bir chaqiriq natijasi bazadagi holat bilan mos
    expect(results.filter((r) => r.ok && r.value.accepted)).toHaveLength(2);
  });

  it('LU-7: only the author decides; LU-9: leaving reopens a full lineup', async () => {
    const lineup = await openLineup(actor(17), 16, 1);
    await join(55, lineup);
    expect(await lineups.accept(actor(55), lineup.id, hex(55))).toEqual({
      ok: false,
      error: 'FORBIDDEN',
    });
    const r = await lineups.accept(actor(17), lineup.id, hex(55));
    expect(r.ok && r.value.lineup.status).toBe('FULL');
    const left = await lineups.leave(actor(55), lineup.id);
    expect(left.ok && left.value.lineup.status).toBe('OPEN');
  });

  it('EC-L5: a player accepted elsewhere at the same time cannot join', async () => {
    const a = await openLineup(actor(18), 17, 3, 0);
    const b = await openLineup(actor(19), 17, 3, 1);
    await join(56, a);
    await lineups.accept(actor(18), a.id, hex(56));
    expect(await lineups.requestJoin(actor(56), b.id, 1)).toEqual({
      ok: false,
      error: 'PLAYER_OVERLAP',
    });
    // Booking egasi ham shu vaqtda o'ynaydi
    expect(await lineups.requestJoin(actor(18), b.id, 1)).toEqual({
      ok: false,
      error: 'PLAYER_OVERLAP',
    });
  });

  it('LU-5: at most 3 pending requests at a time; LU-1: at most 2 open lineups per author', async () => {
    const own = [await openLineup(actor(20), 18, 3, 1), await openLineup(actor(20), 19, 3, 1)];
    expect(own).toHaveLength(2);
    const third = await confirmed(actor(20), 20, 1);
    expect(await lineups.open(actor(20), { bookingId: third, needed: 2 })).toEqual({
      ok: false,
      error: 'TOO_MANY_OPEN',
    });
    for (const l of own) await join(60, l);
    await join(60, await openLineup(actor(21), 21, 3, 1));
    const fourth = await openLineup(actor(22), 22, 3, 1);
    expect(await lineups.requestJoin(actor(60), fourth.id, 1)).toEqual({
      ok: false,
      error: 'TOO_MANY_PENDING',
    });
  });

  it('EC-L4: a cancelled booking cancels the lineup; accepted players stay for notification', async () => {
    const lineup = await openLineup(actor(23), 8, 3, 1);
    await join(61, lineup);
    await join(62, lineup);
    await lineups.accept(actor(23), lineup.id, hex(61));
    const c = await bookings.cancelByPlayer(actor(23), lineup.bookingId);
    expect(c.ok).toBe(true);
    const r = await lineups.cancelForBooking(lineup.bookingId, 'BOOKING_INACTIVE');
    expect(r?.lineup.status).toBe('CANCELLED');
    expect(r?.changed.map((x) => x.userId)).toEqual([hex(62)]);
    expect(r?.lineup.accepted.map((x) => x.userId)).toEqual([hex(61)]);
    expect(await lineups.cancelForBooking(lineup.bookingId, 'BOOKING_INACTIVE')).toBeNull();
  });

  it('LU-8 / LU-11: the sweep expires pending requests 30 min before and the lineup at start', async () => {
    const lineup = await openLineup(actor(24), 9, 3, 1);
    await join(63, lineup);
    const start = lineup.range.start.getTime();
    const saved = clock.now();

    clock.set(new Date(start - 30 * 60_000));
    await lineups.sweep();
    let fresh = await lineups.byId(lineup.id);
    expect(fresh?.status).toBe('OPEN');
    expect(fresh?.requests[0]?.status).toBe('EXPIRED');

    clock.set(new Date(start));
    await lineups.sweep();
    fresh = await lineups.byId(lineup.id);
    expect(fresh?.status).toBe('EXPIRED');
    clock.set(saved);
  });
});
