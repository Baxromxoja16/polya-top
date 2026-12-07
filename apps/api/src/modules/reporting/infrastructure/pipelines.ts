import type { mongo } from 'mongoose';

/**
 * ADR-0007: admin hisobotlari uchun aggregation bo'laklari. Bandlov holatlarining ma'nosi
 * Booking domain'idagi bilan bir xil (backend TZ 4.4.1) — shu yerda faqat o'qiladi.
 */
type Stage = mongo.Document;

export const COLLECTIONS = {
  bookings: 'bookings',
  venues: 'venues',
  pitches: 'pitches',
  users: 'users',
  cities: 'cities',
  landmarks: 'landmarks',
  subscriptions: 'subscriptions',
  reviews: 'reviews',
  standing: 'standing_bookings',
  lineups: 'lineups',
  campaigns: 'campaigns',
  broadcasts: 'owner_broadcasts',
} as const;

/** Slotni egallagan (o'ynaladigan yoki o'ynalgan) holatlar */
export const GAME_STATUSES = ['CONFIRMED', 'COMPLETED', 'NO_SHOW'] as const;
/** Taxminiy aylanmaga kiradiganlar (kelmagan o'yin pul keltirmagan) */
const REVENUE_STATUSES = ['CONFIRMED', 'COMPLETED'];

const eq = (a: unknown, b: unknown) => ({ $eq: [a, b] });
const and = (...xs: unknown[]) => ({ $and: xs });
const when = (cond: unknown) => ({ $cond: [cond, 1, 0] });

/**
 * Har bir bandlovga hisoblangan maydonlar:
 * - `origin`: REQUEST (o'yinchi so'rovi) / MANUAL (qo'lda) / STANDING (doimiy bron haftasi);
 * - `decision`: Owner/Staff'ning birinchi qarori (PENDING → CONFIRMED/REJECTED, `by` bor);
 * - `everConfirmed`: qachondir tasdiqlanganmi (keyin bekor qilingan/o'ynalgan bo'lsa ham);
 * - `responseMin`: so'rovdan qarorgacha, daqiqa.
 */
export const bookingFacts: Stage[] = [
  {
    $addFields: {
      origin: {
        $cond: [
          { $ne: [{ $ifNull: ['$seriesId', null] }, null] },
          'STANDING',
          { $cond: [eq('$source', 'BOT'), 'REQUEST', 'MANUAL'] },
        ],
      },
      decision: {
        $first: {
          $filter: {
            input: { $ifNull: ['$history', []] },
            as: 'h',
            cond: and(
              eq('$$h.from', 'PENDING'),
              { $in: ['$$h.to', ['CONFIRMED', 'REJECTED']] },
              { $ne: [{ $ifNull: ['$$h.by', null] }, null] },
            ),
          },
        },
      },
      everConfirmed: { $in: ['CONFIRMED', { $ifNull: ['$history.to', []] }] },
    },
  },
  {
    $addFields: {
      responseMin: {
        $cond: [
          { $ifNull: ['$decision', false] },
          { $divide: [{ $subtract: ['$decision.at', '$createdAt'] }, 60_000] },
          null,
        ],
      },
    },
  },
];

/** `bookingFacts`dan keyin: so'rovlar voronkasi (`FunnelCounts`) */
export function funnelGroup(key: unknown): Stage {
  return {
    $group: {
      _id: key,
      requests: { $sum: 1 },
      confirmed: { $sum: when('$everConfirmed') },
      rejectedByOwner: {
        $sum: when(and(eq('$status', 'REJECTED'), eq('$rejectReason', 'OWNER'))),
      },
      slotTaken: { $sum: when(and(eq('$status', 'REJECTED'), eq('$rejectReason', 'SLOT_TAKEN'))) },
      expired: { $sum: when(eq('$status', 'EXPIRED')) },
      withdrawn: {
        $sum: when(and(eq('$status', 'CANCELLED_BY_PLAYER'), { $not: ['$everConfirmed'] })),
      },
      pending: { $sum: when(eq('$status', 'PENDING')) },
      cancelledByPlayer: {
        $sum: when(and(eq('$status', 'CANCELLED_BY_PLAYER'), '$everConfirmed')),
      },
      cancelledByOwner: { $sum: when(eq('$status', 'CANCELLED_BY_OWNER')) },
      completed: { $sum: when(eq('$status', 'COMPLETED')) },
      noShow: { $sum: when(eq('$status', 'NO_SHOW')) },
      responseMedian: { $median: { input: '$responseMin', method: 'approximate' } },
      responseP90s: { $percentile: { input: '$responseMin', p: [0.9], method: 'approximate' } },
      lastRequestAt: { $max: '$createdAt' },
      lastDecisionAt: { $max: '$decision.at' },
    },
  };
}

/** `bookingFacts`dan keyin: o'yinlar (`GamesCounts`) */
export function gamesGroup(key: unknown): Stage {
  return {
    $group: {
      _id: key,
      total: { $sum: 1 },
      request: { $sum: when(eq('$origin', 'REQUEST')) },
      manual: { $sum: when(eq('$origin', 'MANUAL')) },
      standing: { $sum: when(eq('$origin', 'STANDING')) },
      completed: { $sum: when(eq('$status', 'COMPLETED')) },
      noShow: { $sum: when(eq('$status', 'NO_SHOW')) },
      revenue: { $sum: { $cond: [{ $in: ['$status', REVENUE_STATUSES] }, '$price', 0] } },
    },
  };
}

/** `$group` natijasidagi `responseP90s: [x]` → `responseP90: x` */
export function unwrapPercentile<T extends { responseP90s?: (number | null)[] }>(
  row: T,
): Omit<T, 'responseP90s'> & { responseP90: number | null } {
  const { responseP90s, ...rest } = row;
  return { ...rest, responseP90: responseP90s?.[0] ?? null };
}

/** Regex maxsus belgilarini qochirish — foydalanuvchi matni qidiruvga xavfsiz tushadi */
export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
