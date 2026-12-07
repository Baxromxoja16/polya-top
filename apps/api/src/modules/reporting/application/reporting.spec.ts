import { describe, expect, it } from 'vitest';
import { EMPTY_FUNNEL, toFunnel, toGames } from './funnel.js';
import { daysOf, InvalidPeriodError, makePeriod, previousPeriod, resolvePeriod } from './period.js';

const TZ = 'Asia/Tashkent';

describe('period (frontend TZ 3)', () => {
  it('turns city-local days into UTC bounds, both ends inclusive', () => {
    const p = makePeriod('2026-12-01', '2026-12-07', TZ);
    expect(p.days).toBe(7);
    // Toshkent UTC+5: 1-dekabr 00:00 = 30-noyabr 19:00 UTC
    expect(p.start.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(p.end.toISOString()).toBe('2026-12-07T19:00:00.000Z');
    expect(daysOf(p)).toHaveLength(7);
  });

  it('defaults to the 30 days ending today in the city zone', () => {
    // 6-dekabr 20:30 UTC = 7-dekabr 01:30 Toshkent
    const p = resolvePeriod({}, new Date('2026-12-06T20:30:00Z'), TZ);
    expect(p).toMatchObject({ from: '2026-11-08', to: '2026-12-07', days: 30 });
  });

  it('derives the missing end from the given one', () => {
    expect(resolvePeriod({ from: '2026-12-01' }, new Date(), TZ).to).toBe('2026-12-30');
    expect(resolvePeriod({ to: '2026-12-30' }, new Date(), TZ).from).toBe('2026-12-01');
  });

  it('previous period has the same length and ends the day before', () => {
    const prev = previousPeriod(makePeriod('2026-12-01', '2026-12-07', TZ));
    expect(prev).toMatchObject({ from: '2026-11-24', to: '2026-11-30', days: 7 });
  });

  it('rejects reversed, too long and impossible dates', () => {
    expect(() => makePeriod('2026-12-07', '2026-12-01', TZ)).toThrow(InvalidPeriodError);
    expect(() => makePeriod('2025-01-01', '2026-12-01', TZ)).toThrow(InvalidPeriodError);
    expect(() => resolvePeriod({ from: '2026-02-30' }, new Date(), TZ)).toThrow(InvalidPeriodError);
  });
});

describe('request funnel (frontend TZ 3.1)', () => {
  it('computes response, ignore and conversion rates over awaited requests', () => {
    const f = toFunnel({
      requests: 20,
      confirmed: 8,
      rejectedByOwner: 3,
      slotTaken: 1,
      expired: 4,
      withdrawn: 2,
      pending: 2,
      responseMedian: 12.345,
      responseP90: 47.06,
    });
    // Javob kutilgan: 20 − 2 kutilmoqda − 2 qaytarib olingan = 16
    expect(f.responseRate).toBe(75); // (8 + 3 + 1) / 16
    expect(f.ignoreRate).toBe(25); // 4 / 16
    expect(f.conversion).toBe(40); // 8 / 20
    expect(f.responseMinutes).toEqual({ median: 12.3, p90: 47.1 });
  });

  it('reports "no data" (null), not 0%, when nothing was awaited', () => {
    const f = toFunnel({ ...EMPTY_FUNNEL, requests: 1, pending: 1 });
    expect(f.responseRate).toBeNull();
    expect(f.ignoreRate).toBeNull();
    expect(f.conversion).toBe(0);
    expect(toFunnel(undefined)).toMatchObject({ requests: 0, conversion: null });
  });

  it('maps games by origin', () => {
    expect(toGames({ total: 5, request: 3, manual: 1, standing: 1, revenue: 450_000 })).toEqual({
      total: 5,
      byOrigin: { REQUEST: 3, MANUAL: 1, STANDING: 1 },
      completed: 0,
      noShow: 0,
      revenue: 450_000,
    });
  });
});
