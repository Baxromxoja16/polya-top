import { TimeRange } from '@polya/shared-kernel';
import { describe, expect, it } from 'vitest';
import {
  InvalidLineupError,
  Lineup,
  type LineupId,
  type LineupRule,
  LineupRuleError,
} from './lineup.js';

const now = new Date('2026-12-02T10:00:00Z');
const start = new Date('2026-12-02T15:00:00Z');
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

const open = (needed = 3, details = {}, when = now) =>
  Lineup.open({
    id: 'l1' as LineupId,
    code: 'LU-1',
    bookingId: 'b1',
    authorId: 'author',
    cityId: 'c1',
    venueId: 'v1',
    pitchId: 'p1',
    range: TimeRange.of(start, new Date(start.getTime() + 3_600_000)),
    businessDate: '2026-12-02',
    needed,
    details,
    now: when,
  });

const rule = (fn: () => unknown, reason: LineupRule) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(LineupRuleError);
    expect((error as LineupRuleError).reason).toBe(reason);
    return;
  }
  throw new Error(`expected ${reason}`);
};

describe('Lineup (TZ 4.10)', () => {
  it('LU-3: opens with validated details', () => {
    const l = open(3, {
      level: 'MEDIUM',
      costPerPerson: 30_000,
      note: '  Kelinglar,   zo`r o`yin ',
    });
    expect(l.status).toBe('OPEN');
    expect(l.seatsLeft).toBe(3);
    expect(l.note).toBe('Kelinglar, zo`r o`yin');
    expect(() => open(0)).toThrow(InvalidLineupError);
    expect(() => open(11)).toThrow(InvalidLineupError);
    expect(() => open(2, { costPerPerson: 500_001 })).toThrow(InvalidLineupError);
    expect(() => open(2, { note: 'x'.repeat(201) })).toThrow(InvalidLineupError);
    expect(() => open(2, { level: 'PRO' })).toThrow(InvalidLineupError);
    // undefined — "berilmagan", standart null qoladi
    expect(open(2, { level: undefined, note: undefined }).level).toBeNull();
    const l2 = open(2, { level: 'STRONG' });
    l2.edit({ note: 'Izoh', level: undefined }, now);
    expect(l2.level).toBe('STRONG');
  });

  it('LU-1 / EC-L7: cannot open 30 minutes or less before the game', () => {
    rule(() => open(2, {}, new Date(start.getTime() - 30 * 60_000)), 'TOO_LATE');
    expect(open(2, {}, new Date(start.getTime() - 31 * 60_000)).status).toBe('OPEN');
  });

  it('LU-5 / LU-7: request → accept fills seats; the last seat closes the lineup', () => {
    const l = open(3);
    l.requestJoin('a', 2, at(1));
    l.requestJoin('b', 1, at(2));
    l.requestJoin('c', 1, at(3));
    expect(l.accept('a', at(4)).accepted).toBe(true);
    expect(l.seatsLeft).toBe(1);
    const { changed } = l.accept('b', at(5));
    expect(l.status).toBe('FULL');
    // c joy qolmagani uchun avtomatik rad etildi
    expect(changed.map((r) => [r.userId, r.status, r.declineReason])).toEqual([
      ['b', 'ACCEPTED', null],
      ['c', 'DECLINED', 'FULL'],
    ]);
  });

  it('EC-L12 / EC-L1: a party bigger than the seats left is declined as FULL on accept', () => {
    const l = open(3);
    l.requestJoin('a', 2, at(1));
    l.requestJoin('b', 2, at(2));
    l.accept('a', at(3));
    expect(l.partySizes()).toEqual([1]);
    const r = l.accept('b', at(4));
    expect(r.accepted).toBe(false);
    expect(l.requests[1]).toMatchObject({ status: 'DECLINED', declineReason: 'FULL' });
    rule(() => l.requestJoin('c', 2, at(5)), 'NO_SEATS');
  });

  it('LU-5 / EC-L8 / EC-B2: own lineup, duplicate active request, bad party size', () => {
    const l = open(3);
    rule(() => l.requestJoin('author', 1, at(1)), 'OWN_LINEUP');
    l.requestJoin('a', 1, at(1));
    rule(() => l.requestJoin('a', 1, at(2)), 'ALREADY_REQUESTED');
    expect(() => l.requestJoin('b', 4, at(2))).toThrow(InvalidLineupError);
    expect(() => l.requestJoin('b', 0, at(2))).toThrow(InvalidLineupError);
  });

  it('EC-L13: one retry after withdrawing; none after decline or removal', () => {
    const l = open(5);
    l.requestJoin('a', 1, at(1));
    l.withdraw('a', at(2));
    l.requestJoin('a', 1, at(3));
    l.withdraw('a', at(4));
    rule(() => l.requestJoin('a', 1, at(5)), 'NOT_ALLOWED_AGAIN');

    l.requestJoin('b', 1, at(1));
    l.decline('b', at(2));
    rule(() => l.requestJoin('b', 1, at(3)), 'NOT_ALLOWED_AGAIN');

    l.requestJoin('c', 1, at(1));
    l.accept('c', at(2));
    l.remove('c', at(3));
    rule(() => l.requestJoin('c', 1, at(4)), 'NOT_ALLOWED_AGAIN');
  });

  it('LU-9: leaving or removal reopens a FULL lineup', () => {
    const l = open(1);
    l.requestJoin('a', 1, at(1));
    l.accept('a', at(2));
    expect(l.status).toBe('FULL');
    l.leave('a', at(3));
    expect(l.status).toBe('OPEN');
    expect(l.seatsLeft).toBe(1);
    rule(() => l.leave('a', at(4)), 'NOT_ACCEPTED');
  });

  it('LU-10 / EC-L11: needed cannot drop below accepted; reaching it fills the lineup', () => {
    const l = open(4);
    l.requestJoin('a', 2, at(1));
    l.requestJoin('b', 1, at(2));
    l.accept('a', at(3));
    rule(() => l.edit({ needed: 1 }, at(4)), 'BELOW_ACCEPTED');
    const declined = l.edit({ needed: 2, note: 'Yangi izoh' }, at(4));
    expect(l.status).toBe('FULL');
    expect(l.note).toBe('Yangi izoh');
    expect(declined.map((r) => r.userId)).toEqual(['b']);
    l.edit({ needed: 3 }, at(5));
    expect(l.status).toBe('OPEN');
  });

  it('EC-L3: a closed or full lineup takes no requests', () => {
    const l = open(2);
    l.requestJoin('a', 1, at(1));
    expect(l.close(at(2)).map((r) => r.declineReason)).toEqual(['CLOSED']);
    expect(l.status).toBe('CLOSED');
    rule(() => l.requestJoin('b', 1, at(3)), 'NOT_OPEN');
    rule(() => l.close(at(3)), 'NOT_OPEN');
  });

  it('EC-L4: cancel keeps accepted players (to notify them) and is idempotent', () => {
    const l = open(3);
    l.requestJoin('a', 1, at(1));
    l.requestJoin('b', 1, at(1));
    l.accept('a', at(2));
    expect(l.cancel('BOOKING_INACTIVE', at(3)).map((r) => r.userId)).toEqual(['b']);
    expect(l.status).toBe('CANCELLED');
    expect(l.accepted.map((r) => r.userId)).toEqual(['a']);
    expect(l.cancel('BOOKING_INACTIVE', at(4))).toEqual([]);
  });

  it('LU-8 / LU-11: pending expires 30 min before start; lineup expires at start', () => {
    const l = open(3);
    l.requestJoin('a', 1, at(1));
    expect(l.expirePending(new Date(start.getTime() - 31 * 60_000))).toEqual([]);
    const cutoff = new Date(start.getTime() - 30 * 60_000);
    expect(l.isJoinableAt(cutoff)).toBe(false);
    rule(() => l.requestJoin('b', 1, cutoff), 'TOO_LATE');
    expect(l.expirePending(cutoff).map((r) => r.status)).toEqual(['EXPIRED']);
    expect(l.expire(new Date(start.getTime() - 1))).toEqual([]);
    l.expire(start);
    expect(l.status).toBe('EXPIRED');
  });

  it('EC-L14: a blocked participant is dropped and the seat reopens', () => {
    const l = open(1);
    l.requestJoin('a', 1, at(1));
    l.accept('a', at(2));
    expect(l.dropUser('a', at(3))?.status).toBe('LEFT');
    expect(l.status).toBe('OPEN');
    expect(l.dropUser('nobody', at(3))).toBeNull();
  });

  it('reconstitute copies requests (no shared mutable state)', () => {
    const l = open(2);
    l.requestJoin('a', 1, at(1));
    const copy = Lineup.reconstitute(
      l.id,
      {
        code: l.code,
        bookingId: l.bookingId,
        authorId: l.authorId,
        cityId: l.cityId,
        venueId: l.venueId,
        pitchId: l.pitchId,
        range: l.range,
        businessDate: l.businessDate,
        needed: l.needed,
        level: l.level,
        costPerPerson: l.costPerPerson,
        note: l.note,
        status: l.status,
        cancelReason: l.cancelReason,
        requests: [...l.requests],
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      },
      1,
    );
    copy.accept('a', at(2));
    expect(l.requests[0]?.status).toBe('PENDING');
  });
});
