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
import {
  type BookingActor,
  BookingQueries,
  BookingService,
  StandingBookingService,
} from '../../src/modules/booking/index.js';
import type { Actor } from '../../src/modules/catalog/application/actor.js';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { GeographyAdminService } from '../../src/modules/geography/index.js';
import {
  AvailabilityService,
  OpeningHours,
  SchedulingFacade,
} from '../../src/modules/scheduling/index.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const TZ = 'Asia/Tashkent';
const DAY = 86_400_000;
const hex = (n: number) => n.toString(16).padStart(24, '0');
const player = (n: number): BookingActor => ({
  userId: hex(5000 + n),
  roles: ['PLAYER'],
  phone: `+99891000${String(n).padStart(4, '0')}`,
});

describe('StandingBookingService (e2e): TZ 4.4.2, Q19', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let standing: StandingBookingService;
  let bookings: BookingService;
  let queries: BookingQueries;
  let availability: AvailabilityService;
  let scheduling: SchedulingFacade;
  const clock = new FixedClock(new Date());
  const today = zonedParts(clock.now(), TZ).date;
  const day = addDays(today, 2);
  const week = (n: number) => addDays(day, 7 * n);
  const at = (date: string, hour: number) => zonedToUtc(date, hour, TZ);
  const owner: BookingActor & Actor = {
    userId: hex(1),
    roles: ['OWNER'],
    phone: '+998901112233',
    cityId: null,
  };
  let pitch: string;
  let pitch2: string;

  beforeAll(async () => {
    infra = await startInfra();
    app = await createTestApp({ MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl }, { clock });
    standing = app.get(StandingBookingService);
    bookings = app.get(BookingService);
    queries = app.get(BookingQueries);
    availability = app.get(AvailabilityService);
    scheduling = app.get(SchedulingFacade);
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    owner.cityId = city.id;
    for (const name of ['Doimiy Arena', 'Ikkinchi Arena']) {
      const r = await app.get(RegisterVenueUseCase).execute({
        actor: owner,
        name,
        landmarkText: `${name}, markaz`,
        hours: OpeningHours.of(8, 2),
        pricePerHour: Money.of(150_000),
      });
      if (!r.ok) throw new Error(r.error);
      await app
        .get(VenueManagementService)
        .approve(
          { userId: 'x', roles: ['ADMIN'], phone: null, cityId: null },
          r.value.venue.id as VenueId,
        );
      if (pitch) pitch2 = r.value.pitch.id;
      else pitch = r.value.pitch.id;
    }
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  const requestSeries = (
    who: BookingActor,
    hour: number,
    endsOn: string | null = null,
    p = pitch,
  ) => standing.request(who, { pitchId: p, start: at(day, hour), hours: 1, endsOn });
  const statusAt = async (date: string, hour: number, p = pitch) =>
    (await availability.dayView(p, date, TZ)).find((s) => s.hour === hour)?.status;

  let seriesId = '';

  it('SB-1a/SB-4: a request lists already-booked weeks; confirm opens the rest at once', async () => {
    // 3-hafta 20:00 — qo'lda bandlov bilan band (ufqdan tashqari: Owner uchun mumkin)
    const manual = await bookings.createManual(owner, {
      pitchId: pitch,
      start: at(week(2), 20),
      hours: 1,
      guestName: 'Mehmon',
      guestPhone: null,
    });
    expect(manual.ok).toBe(true);
    // 2-hafta 20:00 — boshqa o'yinchining kutilayotgan so'rovi (tasdiqlanganda rad etiladi)
    const other = await bookings.request(player(9), {
      pitchId: pitch,
      start: at(week(1), 20),
      hours: 1,
    });
    expect(other.ok).toBe(true);

    const r = await requestSeries(player(1), 20);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.series.status).toBe('PENDING');
    expect(r.value.conflicts).toEqual([week(2)]);
    expect(r.value.price.amount).toBe(150_000);
    seriesId = r.value.series.id;
    // Seriya so'rovi slot egallamaydi
    expect(await statusAt(day, 20)).toBe('FREE');

    const c = await standing.confirm(owner, seriesId);
    if (!c.ok) throw new Error(c.error);
    expect(c.value.series.status).toBe('ACTIVE');
    expect(c.value.occurrences.map((b) => b.businessDate)).toEqual([week(0), week(1)]);
    expect(c.value.conflicts).toEqual([week(2)]);
    expect(c.value.rejected.map((b) => b.playerId)).toEqual([player(9).userId]);
    expect(await statusAt(day, 20)).toBe('BOOKED');
    expect(await statusAt(week(1), 20)).toBe('BOOKED');
    // Bir martalik bandlovchi seriya haftasini ololmaydi
    expect(
      await bookings.request(player(2), { pitchId: pitch, start: at(week(1), 20), hours: 1 }),
    ).toEqual({ ok: false, error: 'BOOKED' });
  });

  it('SB-12/EC-B2: a duplicate series and a third live series are refused', async () => {
    // Faol seriyaning vaqti band — qayta so'rash shunchaki "band"
    expect(await requestSeries(player(1), 20)).toEqual({ ok: false, error: 'BOOKED' });
    expect((await requestSeries(player(1), 10)).ok).toBe(true);
    expect(await requestSeries(player(1), 10)).toEqual({ ok: false, error: 'DUPLICATE' });
    expect(await requestSeries(player(1), 11)).toEqual({ ok: false, error: 'TOO_MANY_STANDING' });
  });

  it('EC-SB5: a series overlapping own booking elsewhere is refused', async () => {
    const own = await bookings.request(player(3), {
      pitchId: pitch2,
      start: at(week(1), 18),
      hours: 1,
    });
    expect(own.ok).toBe(true);
    expect(await requestSeries(player(3), 18)).toEqual({ ok: false, error: 'PLAYER_OVERLAP' });
  });

  it('SB-6: a series week is cancelled only through skip rules', async () => {
    const weeks = await queries.playerUpcoming(player(1).userId);
    const first = weeks.find((b) => b.seriesId === seriesId && b.businessDate === week(0));
    if (!first) throw new Error('no week');
    expect(await bookings.cancelByPlayer(player(1), first.id)).toEqual({
      ok: false,
      error: 'SERIES_WEEK',
    });
    const s = await standing.skipWeek(player(1), first.id);
    expect(s.ok && s.value.kind).toBe('SKIPPED');
    // SB-7: bo'shagan hafta hammaga ochiladi
    expect(await statusAt(day, 20)).toBe('FREE');
  });

  it('SB-6: the third consecutive skip warns first, then ends the series and frees its weeks', async () => {
    const weeks = (await queries.playerUpcoming(player(1).userId)).filter(
      (b) => b.seriesId === seriesId && b.status === 'CONFIRMED',
    );
    expect(weeks.map((b) => b.businessDate)).toEqual([week(1)]);
    // Ketma-ket 2-skip: ruxsat; 3-hafta band edi (neytral) — ketma-ketlikni uzmaydi
    const third = weeks[0];
    if (!third) throw new Error('no week');
    expect((await standing.skipWeek(player(1), third.id)).ok).toBe(true);

    // Oyna surilgach keyingi hafta ochiladi
    clock.advanceBy(7 * DAY);
    const sweep = await standing.sweep();
    expect(sweep.created).toBeGreaterThanOrEqual(1);
    expect((await standing.sweep()).created).toBe(0); // EC-SB8: idempotent
    const next = (await queries.playerUpcoming(player(1).userId)).find(
      (b) => b.seriesId === seriesId && b.businessDate === week(3),
    );
    if (!next) throw new Error('week 4 not materialized');
    expect(await standing.skipWeek(player(1), next.id)).toEqual({
      ok: false,
      error: 'WOULD_END_SERIES',
    });
    const end = await standing.skipWeek(player(1), next.id, true);
    expect(end.ok && end.value.kind).toBe('TERMINATED');
    const series = await standing.findById(seriesId);
    expect([series?.status, series?.terminateReason]).toEqual(['TERMINATED', 'SKIP_LIMIT']);
    expect(await statusAt(week(3), 20)).toBe('FREE');
  });

  it('SB-1c/SB-10: the owner opens a guest series and cancels it with a reason', async () => {
    const r = await standing.openByOwner(owner, {
      pitchId: pitch2,
      start: at(addDays(today, 9), 21),
      hours: 2,
      guestName: 'Sardor jamoasi',
      guestPhone: '998901234567',
      endsOn: null,
    });
    if (!r.ok) throw new Error(r.error);
    expect([r.value.series.status, r.value.forPlayer]).toEqual(['ACTIVE', false]);
    expect(r.value.occurrences.every((b) => b.source === 'MANUAL')).toBe(true);
    expect(r.value.occurrences.length).toBeGreaterThanOrEqual(2);
    expect(await statusAt(addDays(today, 9), 22, pitch2)).toBe('BOOKED');

    const c = await standing.cancelByOwner(owner, r.value.series.id, "Maydon ta'mirga yopiladi");
    if (!c.ok) throw new Error(c.error);
    expect(c.value.released.every((b) => b.status === 'CANCELLED_BY_OWNER')).toBe(true);
    expect(await statusAt(addDays(today, 9), 22, pitch2)).toBe('FREE');
  });

  it('SB-9: ending notice once per end date; extend opens new weeks; the series ends after its last week', async () => {
    const start = addDays(zonedParts(clock.now(), TZ).date, 3);
    const r = await standing.request(player(4), {
      pitchId: pitch2,
      start: at(start, 12),
      hours: 1,
      endsOn: addDays(start, 7),
    });
    if (!r.ok) throw new Error(r.error);
    const c = await standing.confirm(owner, r.value.series.id);
    expect(c.ok && c.value.occurrences.length).toBe(2);
    expect(await standing.dueEndingNotices()).toEqual([]);
    clock.advanceBy(4 * DAY); // oxirgi haftaga 6 kun qoldi
    const notices = await standing.dueEndingNotices();
    expect(notices.map((s) => s.id)).toContain(r.value.series.id);
    expect((await standing.dueEndingNotices()).map((s) => s.id)).not.toContain(r.value.series.id);

    const e = await standing.extend(player(4), r.value.series.id, addDays(start, 21));
    if (!e.ok) throw new Error(e.error);
    const weeks = (await queries.playerUpcoming(player(4).userId)).filter(
      (b) => b.seriesId === r.value.series.id,
    );
    expect(weeks.map((b) => b.businessDate)).toEqual([7, 14, 21].map((d) => addDays(start, d)));

    clock.advanceBy(30 * DAY);
    const sweep = await standing.sweep();
    expect(sweep.ended.map((s) => s.id)).toContain(r.value.series.id);
  });

  it('SB-8/SB-5: the weekly reminder is claimed once and carries the current price', async () => {
    const start = addDays(zonedParts(clock.now(), TZ).date, 3);
    const r = await standing.request(player(5), {
      pitchId: pitch,
      start: at(start, 9),
      hours: 1,
      endsOn: null,
    });
    if (!r.ok) throw new Error(r.error);
    expect((await standing.confirm(owner, r.value.series.id)).ok).toBe(true);
    await scheduling.setBasePrice(pitch, Money.of(180_000));
    clock.set(new Date(at(start, 9).getTime() - 20 * 3_600_000));
    const due = await standing.dueWeeklyReminders();
    const mine = due.find((d) => d.booking.seriesId === r.value.series.id);
    expect(mine?.oldPrice?.amount).toBe(150_000);
    expect(mine?.booking.price.amount).toBe(180_000);
    expect(
      (await standing.dueWeeklyReminders()).some((d) => d.booking.seriesId === r.value.series.id),
    ).toBe(false);
  });

  it('SB-11: two no-shows in 8 weeks end the series', async () => {
    const base = zonedParts(clock.now(), TZ).date;
    const r = await standing.request(player(6), {
      pitchId: pitch2,
      start: at(addDays(base, 1), 15),
      hours: 1,
      endsOn: null,
    });
    if (!r.ok) throw new Error(r.error);
    expect((await standing.confirm(owner, r.value.series.id)).ok).toBe(true);
    let ended = null;
    for (let i = 0; i < 2; i++) {
      const w = (await queries.playerUpcoming(player(6).userId)).find(
        (b) => b.seriesId === r.value.series.id && b.status === 'CONFIRMED',
      );
      if (!w) throw new Error('no week');
      clock.set(new Date(w.range.end.getTime() + 60_000));
      await bookings.sweep();
      expect((await bookings.markNoShow(owner, w.id)).ok).toBe(true);
      ended = await standing.afterNoShow(w.id);
      if (i === 0) expect(ended).toBeNull();
    }
    expect(ended?.series.terminateReason).toBe('NO_SHOW_LIMIT');
  });

  it('EC-SB4: confirming a series races a one-off confirm on its first week — exactly one holds the slot', async () => {
    const base = zonedParts(clock.now(), TZ).date;
    const first = addDays(base, 2);
    const series = await standing.request(player(7), {
      pitchId: pitch,
      start: at(first, 14),
      hours: 1,
      endsOn: null,
    });
    const single = await bookings.request(player(8), {
      pitchId: pitch,
      start: at(first, 14),
      hours: 1,
    });
    if (!series.ok || !single.ok) throw new Error('setup');
    const [a, b] = await Promise.all([
      standing.confirm(owner, series.value.series.id),
      bookings.confirm(owner, single.value.booking.id),
    ]);
    const holders = (
      await queries.venueSchedule([series.value.context.venue.id], at(first, 14), at(first, 15))
    ).filter((x) => x.status === 'CONFIRMED' && x.pitchId === pitch);
    expect(holders).toHaveLength(1);
    // Seriya baribir faollashadi: yutqazgan bo'lsa, birinchi hafta — neytral to'qnashuv
    expect(a.ok || b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.value.conflicts).toContain(first);
  });
});
