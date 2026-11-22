import { addDays, Money, TimeRange } from '@polya/shared-kernel';
import { describe, expect, it } from 'vitest';
import { Booking, type BookingId, BookingTransitionError } from './booking.js';
import {
  checkSkip,
  InvalidStandingError,
  reachedNoShowLimit,
  type SeriesWeek,
  StandingBooking,
  type StandingBookingId,
  StandingTransitionError,
  skipsInWindow,
  weekOutcome,
} from './standing-booking.js';

const now = new Date('2026-11-20T10:00:00Z');
// 2026-11-24 — seshanba
const TUESDAY = '2026-11-24';

const request = (endsOn: string | null = null) =>
  StandingBooking.request({
    id: 's1' as StandingBookingId,
    code: 'PS-AAAAAAA',
    pitchId: 'p1',
    venueId: 'v1',
    ownerId: 'o1',
    playerId: 'u1',
    hour: 20,
    hours: 1,
    startsOn: TUESDAY,
    endsOn,
    expiresAt: new Date(now.getTime() + 3_600_000),
    now,
  });

const weeks = (...outcomes: SeriesWeek['outcome'][]): SeriesWeek[] =>
  outcomes.map((outcome, i) => ({ date: addDays(TUESDAY, 7 * i), outcome }));

describe('StandingBooking (TZ 4.4.2)', () => {
  it('SB-1a: a player request is PENDING on the weekday of its first date', () => {
    const s = request();
    expect(s.status).toBe('PENDING');
    expect(s.weekday).toBe(2);
    expect(s.isLive).toBe(true);
  });

  it('SB-4: confirm activates; an expired request cannot be confirmed', () => {
    const s = request();
    expect(() => s.confirm('o1', new Date(now.getTime() + 2 * 3_600_000))).toThrow(
      StandingTransitionError,
    );
    s.confirm('o1', now);
    expect(s.status).toBe('ACTIVE');
    expect(s.expiresAt).toBeNull();
  });

  it('SB-1b/c: the owner opens a series for a guest — ACTIVE at once; needs a player or a guest', () => {
    const s = StandingBooking.openByOwner({
      id: 's2' as StandingBookingId,
      code: 'PS-B',
      pitchId: 'p1',
      venueId: 'v1',
      ownerId: 'o1',
      createdBy: 'o1',
      playerId: null,
      guest: { name: ' Sardor ', phone: null },
      hour: 25,
      hours: 2,
      startsOn: TUESDAY,
      endsOn: null,
      now,
    });
    expect(s.status).toBe('ACTIVE');
    expect(s.guest?.name).toBe('Sardor');
    expect(() =>
      StandingBooking.openByOwner({
        id: 's3' as StandingBookingId,
        code: 'PS-C',
        pitchId: 'p1',
        venueId: 'v1',
        ownerId: 'o1',
        createdBy: 'o1',
        playerId: null,
        guest: null,
        hour: 20,
        hours: 1,
        startsOn: TUESDAY,
        endsOn: null,
        now,
      }),
    ).toThrow(InvalidStandingError);
  });

  it('SB-2: weekly dates respect the start and the optional end date', () => {
    const s = request('2026-12-08');
    expect(s.datesBetween('2026-11-20', '2026-12-31')).toEqual([
      '2026-11-24',
      '2026-12-01',
      '2026-12-08',
    ]);
    expect(request().datesBetween('2026-11-25', '2026-12-09')).toEqual([
      '2026-12-01',
      '2026-12-08',
    ]);
  });

  it('SB-3: pending dates continue after the materialized window', () => {
    const s = request();
    s.confirm('o1', now);
    expect(s.pendingDates('2026-12-01')).toEqual(['2026-11-24', '2026-12-01']);
    s.advance('2026-12-01', now);
    expect(s.pendingDates('2026-12-01')).toEqual([]);
    expect(s.pendingDates('2026-12-15')).toEqual(['2026-12-08', '2026-12-15']);
  });

  it('SB-9: extend moves the end forward or makes it open-ended; end after the last week', () => {
    const s = request('2026-12-08');
    s.confirm('o1', now);
    expect(() => s.extend('2026-12-01', 'u1', now)).toThrow(InvalidStandingError);
    expect(s.markEndingNotice(now)).toBe(true);
    expect(s.markEndingNotice(now)).toBe(false);
    s.extend('2026-12-29', 'u1', now);
    expect(s.endsOn).toBe('2026-12-29');
    expect(s.markEndingNotice(now)).toBe(true);
    expect(() => s.end('2026-12-29', now)).toThrow(StandingTransitionError);
    s.end('2026-12-30', now);
    expect(s.status).toBe('ENDED');
  });

  it('SB-10/SB-11: cancel needs a reason from the owner; terminate keeps the reason', () => {
    const a = request();
    expect(() => a.cancelByOwner('o1', '  ', now)).toThrow(InvalidStandingError);
    a.cancelByOwner('o1', "Ta'mir", now);
    expect(a.status).toBe('CANCELLED_BY_OWNER');
    const b = request();
    b.confirm('o1', now);
    b.terminate('SKIP_LIMIT', now);
    expect([b.status, b.terminateReason]).toEqual(['TERMINATED', 'SKIP_LIMIT']);
    expect(b.isLive).toBe(false);
  });
});

describe('Skip rules (TZ SB-6)', () => {
  it('two consecutive skips are allowed, the third is not', () => {
    const w = weeks('KEPT', 'SKIPPED', 'KEPT');
    expect(checkSkip(w, addDays(TUESDAY, 21)).allowed).toBe(true);
    const two = weeks('KEPT', 'SKIPPED', 'SKIPPED');
    expect(checkSkip(two, addDays(TUESDAY, 21))).toMatchObject({ allowed: false, consecutive: 3 });
  });

  it('owner-cancelled weeks are neutral: they neither count nor break the run', () => {
    const w = weeks('SKIPPED', 'NEUTRAL', 'SKIPPED');
    expect(checkSkip(w, addDays(TUESDAY, 21))).toMatchObject({ allowed: false, consecutive: 3 });
  });

  it('a played week resets the run, but at most 3 skips fit in 8 weeks', () => {
    const w = weeks('SKIPPED', 'KEPT', 'SKIPPED', 'KEPT', 'SKIPPED', 'KEPT');
    expect(checkSkip(w, addDays(TUESDAY, 42))).toMatchObject({ allowed: false, inWindow: 4 });
    // 8 hafta o'tgach birinchi skip oynadan chiqadi
    expect(checkSkip(w, addDays(TUESDAY, 56))).toMatchObject({ allowed: true, inWindow: 3 });
  });

  it('skipping a future week counts the same as skipping the next one', () => {
    const w = weeks('KEPT', 'KEPT', 'SKIPPED');
    expect(checkSkip(w, TUESDAY)).toMatchObject({ allowed: true, consecutive: 1, inWindow: 2 });
  });

  it('SB-13 counter and SB-11 no-show limit look at the last 8 weeks', () => {
    const w = weeks('SKIPPED', 'NO_SHOW', 'KEPT', 'NO_SHOW');
    expect(skipsInWindow(w, addDays(TUESDAY, 21))).toBe(1);
    expect(skipsInWindow(w, addDays(TUESDAY, 70))).toBe(0);
    expect(reachedNoShowLimit(w, addDays(TUESDAY, 21))).toBe(true);
    expect(reachedNoShowLimit(w, addDays(TUESDAY, 63))).toBe(false);
  });
});

describe('Standing booking weeks (Booking.occurrence)', () => {
  const occurrence = () =>
    Booking.occurrence({
      id: 'b1' as BookingId,
      code: 'PT-A',
      seriesId: 's1',
      pitchId: 'p1',
      venueId: 'v1',
      ownerId: 'o1',
      playerId: 'u1',
      guest: null,
      confirmedBy: 'o1',
      range: TimeRange.ofDuration(new Date('2026-11-24T15:00:00Z'), 60),
      businessDate: TUESDAY,
      price: Money.of(150_000),
      now,
    });

  it('a week is CONFIRMED at once and behaves like a bot booking', () => {
    const b = occurrence();
    expect([b.status, b.source, b.seriesId, b.occupiesSlots]).toEqual([
      'CONFIRMED',
      'BOT',
      's1',
      true,
    ]);
  });

  it('SB-6: a late skip is still a late cancel; skip is only for series weeks', () => {
    const b = occurrence();
    b.cancelByPlayer('u1', new Date('2026-11-24T13:00:00Z'), { skip: true });
    expect([b.status, b.skip, b.lateCancel]).toEqual(['CANCELLED_BY_PLAYER', true, true]);
    expect(weekOutcome(b).outcome).toBe('SKIPPED');
    const plain = Booking.request({
      id: 'b2' as BookingId,
      code: 'PT-B',
      pitchId: 'p1',
      venueId: 'v1',
      ownerId: 'o1',
      playerId: 'u1',
      range: TimeRange.ofDuration(new Date('2026-11-24T15:00:00Z'), 60),
      businessDate: TUESDAY,
      price: Money.of(150_000),
      now,
    });
    expect(() => plain.cancelByPlayer('u1', now, { skip: true })).toThrow(BookingTransitionError);
  });

  it('SB-5: reprice changes a future week only', () => {
    const b = occurrence();
    expect(b.reprice(Money.of(150_000), now)).toBe(false);
    expect(b.reprice(Money.of(180_000), now)).toBe(true);
    expect(b.price.amount).toBe(180_000);
    expect(b.reprice(Money.of(200_000), new Date('2026-11-24T16:00:00Z'))).toBe(false);
  });
});

describe('SB-9 extension window', () => {
  it('weeks after the old end are opened after extending', () => {
    const s = request('2026-12-01');
    s.confirm('o1', now);
    s.advance('2026-12-14', now);
    expect(s.pendingDates('2026-12-14')).toEqual([]);
    s.extend(null, 'u1', now);
    expect(s.pendingDates('2026-12-14')).toEqual(['2026-12-08']);
  });
});
