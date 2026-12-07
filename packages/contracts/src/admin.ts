import { z } from 'zod';
import { BOOKING_STATUSES } from './booking.js';
import { localDateSchema, objectIdSchema } from './common.js';

/**
 * Admin web paneli (frontend TZ 3, 4.2). Barcha ko'rsatkichlar backend'da hisoblanadi —
 * frontend formulani takrorlamaydi. Ta'riflar: frontend TZ 3.1.
 */

const instant = z.iso.datetime();
const count = z.number().int().nonnegative();
/** Ulush, % (0–100). Maxraj 0 bo'lsa — `null` ("ma'lumot yo'q", 0% emas) */
const percent = z.number().min(0).max(100).nullable();

export const VENUE_STATUSES = [
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
  'ARCHIVED',
  'BLOCKED',
] as const;
export const USER_ROLES = ['PLAYER', 'OWNER', 'STAFF', 'MODERATOR', 'ADMIN'] as const;
export const STANDING_STATUSES = [
  'PENDING',
  'ACTIVE',
  'REJECTED',
  'EXPIRED',
  'ENDED',
  'CANCELLED_BY_PLAYER',
  'CANCELLED_BY_OWNER',
  'TERMINATED',
] as const;
export const LINEUP_ADMIN_STATUSES = ['OPEN', 'FULL', 'CLOSED', 'EXPIRED', 'CANCELLED'] as const;
export const REVIEW_STATUSES = ['VISIBLE', 'HIDDEN', 'DELETED'] as const;
/** Bandlov manbai: o'yinchi so'rovi (bot/web), qo'lda kiritilgan, doimiy bron haftasi */
export const BOOKING_ORIGINS = ['REQUEST', 'MANUAL', 'STANDING'] as const;

// ---------------------------------------------------------------- so'rovlar (query)

/**
 * Davr — shahar vaqt zonasidagi kunlar, ikkalasi ham kiradi. Ko'pi bilan 366 kun.
 * `from`/`to` berilmasa — oxirgi 30 kun.
 */
export const adminPeriodQuerySchema = z.object({
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
  cityId: objectIdSchema.optional(),
});
export type AdminPeriodQuery = z.infer<typeof adminPeriodQuerySchema>;

/** Admin jadvallari: saralash va jami soni kerak, shuning uchun offset (frontend TZ 4.2) */
const tableQuery = {
  limit: z.coerce.number().int().min(1).max(200).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  order: z.enum(['asc', 'desc']).default('desc'),
};

export const adminVenuesQuerySchema = adminPeriodQuerySchema.extend({
  ...tableQuery,
  status: z.enum(VENUE_STATUSES).optional(),
  plan: z.enum(['FREE', 'PREMIUM']).optional(),
  ownerId: objectIdSchema.optional(),
  q: z.string().trim().max(100).optional(),
  sort: z
    .enum([
      'name',
      'createdAt',
      'requests',
      'confirmed',
      'expired',
      'ignoreRate',
      'responseMinutes',
      'pending',
      'revenue',
      'completeness',
      'rating',
    ])
    .default('requests'),
});
export type AdminVenuesQuery = z.infer<typeof adminVenuesQuerySchema>;

export const adminOwnersQuerySchema = adminPeriodQuerySchema.extend({
  ...tableQuery,
  q: z.string().trim().max(100).optional(),
  sort: z
    .enum([
      'name',
      'venues',
      'requests',
      'expired',
      'ignoreRate',
      'responseRate',
      'responseMinutes',
      'pending',
      'revenue',
    ])
    .default('ignoreRate'),
});
export type AdminOwnersQuery = z.infer<typeof adminOwnersQuerySchema>;

const csv = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .transform((raw) => raw.split(',').filter(Boolean))
    .pipe(z.array(z.enum(values)).max(values.length));

export const adminBookingsQuerySchema = adminPeriodQuerySchema.extend({
  ...tableQuery,
  /** Vergul bilan: `PENDING,EXPIRED` */
  status: csv(BOOKING_STATUSES).optional(),
  origin: z.enum(BOOKING_ORIGINS).optional(),
  venueId: objectIdSchema.optional(),
  ownerId: objectIdSchema.optional(),
  playerId: objectIdSchema.optional(),
  /** Davr qaysi vaqtga qo'llanadi: so'rov yaratilgani yoki o'yin vaqti */
  dateField: z.enum(['createdAt', 'start']).default('createdAt'),
  /** `true` — davr filtri qo'llanmaydi (masalan, hozir kutilayotganlar) */
  allTime: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  /** Bandlov kodi yoki o'yinchi/mehmon telefoni */
  q: z.string().trim().max(64).optional(),
  sort: z
    .enum(['createdAt', 'start', 'price', 'expiresAt', 'responseMinutes'])
    .default('createdAt'),
});
export type AdminBookingsQuery = z.infer<typeof adminBookingsQuerySchema>;

export const adminUsersQuerySchema = z.object({
  ...tableQuery,
  role: z.enum(USER_ROLES).optional(),
  status: z.enum(['ACTIVE', 'BLOCKED']).optional(),
  botBlocked: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasPhone: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cityId: objectIdSchema.optional(),
  /** Ism, @username, telefon yoki Telegram ID */
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['createdAt', 'name', 'botBlockedAt']).default('createdAt'),
});
export type AdminUsersQuery = z.infer<typeof adminUsersQuerySchema>;

export const adminStandingQuerySchema = z.object({
  ...tableQuery,
  status: z.enum(STANDING_STATUSES).optional(),
  venueId: objectIdSchema.optional(),
  playerId: objectIdSchema.optional(),
});
export type AdminStandingQuery = z.infer<typeof adminStandingQuerySchema>;

export const adminLineupsQuerySchema = adminPeriodQuerySchema.extend({
  ...tableQuery,
  status: z.enum(LINEUP_ADMIN_STATUSES).optional(),
  venueId: objectIdSchema.optional(),
  authorId: objectIdSchema.optional(),
});
export type AdminLineupsQuery = z.infer<typeof adminLineupsQuerySchema>;

export const adminReviewsQuerySchema = z.object({
  ...tableQuery,
  status: z.enum(REVIEW_STATUSES).optional(),
  /** Moderatsiya navbati: yashirilgan (shikoyat yoki filtr), moderator hali qaror qilmagan */
  queue: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  venueId: objectIdSchema.optional(),
  authorId: objectIdSchema.optional(),
});
export type AdminReviewsQuery = z.infer<typeof adminReviewsQuerySchema>;

export const adminSubscriptionsQuerySchema = z.object({
  ...tableQuery,
  state: z.enum(['active', 'expiring', 'expired']).optional(),
});
export type AdminSubscriptionsQuery = z.infer<typeof adminSubscriptionsQuerySchema>;

export const adminVenueStatsQuerySchema = adminPeriodQuerySchema.extend({
  venueId: objectIdSchema.optional(),
  ownerId: objectIdSchema.optional(),
});
export type AdminVenueStatsQuery = z.infer<typeof adminVenueStatsQuerySchema>;

// ---------------------------------------------------------------- umumiy bloklar

export const periodSchema = z.object({
  from: localDateSchema,
  to: localDateSchema,
  timeZone: z.string(),
});

/** So'rovlar voronkasi (frontend TZ 3.1) — davrda yaratilgan o'yinchi so'rovlari bo'yicha */
export const requestFunnelSchema = z.object({
  requests: count,
  /** Owner tasdiqlagan (keyin bekor qilingan/o'ynalgan bo'lsa ham) */
  confirmed: count,
  rejectedByOwner: count,
  /** Owner shu vaqtga boshqa so'rovni tanlagan */
  slotTaken: count,
  /** Javobsiz — muddat ichida qaror qilinmagan */
  expired: count,
  /** O'yinchi kutish paytida qaytarib olgan */
  withdrawn: count,
  /** Hali kutilmoqda */
  pending: count,
  cancelledByPlayer: count,
  cancelledByOwner: count,
  completed: count,
  noShow: count,
  responseRate: percent,
  conversion: percent,
  ignoreRate: percent,
  /** Javob vaqti, daqiqa: so'rovdan Owner/Staff qaroriga qadar */
  responseMinutes: z.object({ median: z.number().nullable(), p90: z.number().nullable() }),
});
export type RequestFunnelDto = z.infer<typeof requestFunnelSchema>;

/** O'yinlar — boshlanishi davrga tushgan, slotni egallagan bandlovlar */
export const gamesSchema = z.object({
  total: count,
  byOrigin: z.object({ REQUEST: count, MANUAL: count, STANDING: count }),
  completed: count,
  noShow: count,
  /** Taxminiy aylanma, so'm (CONFIRMED + COMPLETED) */
  revenue: count,
});
export type GamesDto = z.infer<typeof gamesSchema>;

export const adminPersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  username: z.string().nullable(),
  phone: z.string().nullable(),
  telegramId: z.number().int().nullable(),
});
export type PersonDto = z.infer<typeof adminPersonSchema>;

const venueRefSchema = z.object({ id: z.string(), name: z.string(), slug: z.string() });
const pitchRefSchema = z.object({ id: z.string(), name: z.string() });

const pageOfRows = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: count, limit: count, offset: count });

// ---------------------------------------------------------------- overview

export const adminOverviewSchema = z.object({
  period: periodSchema,
  previous: periodSchema,
  users: z.object({
    total: count,
    new: count,
    newPrevious: count,
    withPhone: count,
    owners: count,
    staff: count,
    blocked: count,
    botBlocked: count,
  }),
  venues: z.object({
    byStatus: z.record(z.enum(VENUE_STATUSES), count),
    new: count,
    premium: count,
  }),
  requests: requestFunnelSchema,
  requestsPrevious: requestFunnelSchema,
  games: gamesSchema,
  gamesPrevious: gamesSchema,
  pendingNow: z.object({ total: count, expiringSoon: count, oldestCreatedAt: instant.nullable() }),
  reviews: z.object({ new: count, averageRating: z.number().nullable(), moderationQueue: count }),
  lineups: z.object({ total: count, filled: count, requests: count, accepted: count }),
  standing: z.object({ active: count, pending: count }),
});
export type AdminOverviewDto = z.infer<typeof adminOverviewSchema>;

export const adminTimeseriesPointSchema = z.object({
  date: localDateSchema,
  requests: count,
  confirmed: count,
  rejectedByOwner: count,
  slotTaken: count,
  expired: count,
  withdrawn: count,
  pending: count,
  games: count,
  revenue: count,
  newUsers: count,
  newUsersWithPhone: count,
});
export const adminTimeseriesSchema = z.object({
  period: periodSchema,
  points: z.array(adminTimeseriesPointSchema),
});
export type AdminTimeseriesDto = z.infer<typeof adminTimeseriesSchema>;

/** O'yin boshlanishi bo'yicha: hafta kuni (1 = dushanba … 7) × soat (0–23) */
export const adminHeatmapSchema = z.object({
  period: periodSchema,
  cells: z.array(
    z.object({ weekday: z.number().int().min(1).max(7), hour: z.number().int(), games: count }),
  ),
});
export type AdminHeatmapDto = z.infer<typeof adminHeatmapSchema>;

// ---------------------------------------------------------------- bandlovlar

export const historyEntrySchema = z.object({
  at: instant,
  from: z.string().nullable(),
  to: z.string(),
  by: adminPersonSchema.nullable(),
  /** Kim: o'yinchi, egasi, xodim, admin yoki tizim (muddati, avtomatik) */
  actorRole: z.enum(['PLAYER', 'OWNER', 'STAFF', 'ADMIN', 'SYSTEM']),
  note: z.string().nullable(),
});

export const adminBookingRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: z.enum(BOOKING_STATUSES),
  origin: z.enum(BOOKING_ORIGINS),
  rejectReason: z.enum(['OWNER', 'SLOT_TAKEN']).nullable(),
  venue: venueRefSchema,
  pitch: pitchRefSchema,
  owner: adminPersonSchema.nullable(),
  player: adminPersonSchema.nullable(),
  guest: z.object({ name: z.string(), phone: z.string().nullable() }).nullable(),
  start: instant,
  end: instant,
  businessDate: localDateSchema,
  price: count,
  createdAt: instant,
  expiresAt: instant.nullable(),
  decidedAt: instant.nullable(),
  decidedBy: adminPersonSchema.nullable(),
  responseMinutes: z.number().nullable(),
  lateCancel: z.boolean(),
  seriesId: z.string().nullable(),
  note: z.string().nullable(),
  timeZone: z.string(),
});
export type AdminBookingRowDto = z.infer<typeof adminBookingRowSchema>;

export const adminBookingsPageSchema = pageOfRows(adminBookingRowSchema);
export type AdminBookingsPageDto = z.infer<typeof adminBookingsPageSchema>;

export const adminBookingDetailSchema = adminBookingRowSchema.extend({
  history: z.array(historyEntrySchema),
  /** BK-3b: shu vaqtga kesishadigan boshqa so'rovlar (navbat) */
  queue: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      status: z.enum(BOOKING_STATUSES),
      createdAt: instant,
      player: adminPersonSchema.nullable(),
    }),
  ),
  playerReputation: z.object({ completed: count, noShow: count, lateCancel: count }).nullable(),
});
export type AdminBookingDetailDto = z.infer<typeof adminBookingDetailSchema>;

// ---------------------------------------------------------------- stadionlar va egalar

export const adminVenueRowSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  status: z.enum(VENUE_STATUSES),
  city: z.object({ id: z.string(), name: z.string() }).nullable(),
  owner: adminPersonSchema.nullable(),
  plan: z.enum(['FREE', 'PREMIUM']),
  premiumUntil: instant.nullable(),
  completeness: z.number().int(),
  rating: z.object({ average: z.number(), count }),
  pitches: count,
  createdAt: instant,
  approvedAt: instant.nullable(),
  lastRequestAt: instant.nullable(),
  /** Hozir kutilayotgan so'rovlar (davrga bog'liq emas) */
  pendingNow: count,
  requests: requestFunnelSchema,
  games: gamesSchema,
});
export type AdminVenueRowDto = z.infer<typeof adminVenueRowSchema>;

export const adminVenuesPageSchema = pageOfRows(adminVenueRowSchema);
export type AdminVenuesPageDto = z.infer<typeof adminVenuesPageSchema>;

export const adminVenueDetailSchema = adminVenueRowSchema.extend({
  period: periodSchema,
  landmarkText: z.string(),
  description: z.string().nullable(),
  phones: z.array(z.string()),
  amenities: z.array(z.string()),
  photos: count,
  location: z.object({ lat: z.number(), lng: z.number() }).nullable(),
  district: z.string().nullable(),
  rejectReason: z.string().nullable(),
  timeZone: z.string(),
  staff: z.array(adminPersonSchema),
  pitchList: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      format: z.string().nullable(),
      surface: z.string().nullable(),
      indoor: z.boolean().nullable(),
      lighting: z.boolean().nullable(),
      size: z.string().nullable(),
      status: z.string(),
    }),
  ),
  subscriptionHistory: z.array(
    z.object({
      plan: z.string(),
      startsAt: instant,
      endsAt: instant,
      source: z.string(),
      activatedBy: adminPersonSchema.nullable(),
    }),
  ),
  standingActive: count,
  /** EC-B10: bloklansa bekor bo'ladigan kelgusi faol bandlovlar */
  futureActiveBookings: count,
});
export type AdminVenueDetailDto = z.infer<typeof adminVenueDetailSchema>;

export const adminOwnerRowSchema = z.object({
  owner: adminPersonSchema,
  venues: count,
  venueStatuses: z.record(z.enum(VENUE_STATUSES), count),
  requests: requestFunnelSchema,
  games: gamesSchema,
  manualBookings: count,
  pendingNow: count,
  lastDecisionAt: instant.nullable(),
  lastRequestAt: instant.nullable(),
});
export type AdminOwnerRowDto = z.infer<typeof adminOwnerRowSchema>;

export const adminOwnersPageSchema = pageOfRows(adminOwnerRowSchema);
export type AdminOwnersPageDto = z.infer<typeof adminOwnersPageSchema>;

// ---------------------------------------------------------------- foydalanuvchilar

const reputationSchema = z.object({
  completed: count,
  noShow: count,
  lateCancel: count,
  /** 4.8: 90 kunda 3+ NO_SHOW */
  unreliable: z.boolean(),
});

export const adminUserRowSchema = adminPersonSchema.extend({
  roles: z.array(z.enum(USER_ROLES)),
  status: z.enum(['ACTIVE', 'BLOCKED']),
  language: z.string(),
  cityId: z.string().nullable(),
  botBlocked: z.boolean(),
  botBlockedAt: instant.nullable(),
  marketingOptOut: z.boolean(),
  createdAt: instant,
  bookings: count,
  reputation: reputationSchema,
});
export type AdminUserRowDto = z.infer<typeof adminUserRowSchema>;

export const adminUsersPageSchema = pageOfRows(adminUserRowSchema);
export type AdminUsersPageDto = z.infer<typeof adminUsersPageSchema>;

export const adminUserDetailSchema = adminUserRowSchema.extend({
  firstName: z.string(),
  lastName: z.string().nullable(),
  customName: z.string().nullable(),
  phoneVerifiedAt: instant.nullable(),
  /** O'yinchi sifatida yuborgan so'rovlari — barcha vaqt */
  asPlayer: requestFunnelSchema,
  ownedVenues: z.array(venueRefSchema.extend({ status: z.enum(VENUE_STATUSES) })),
  staffVenues: z.array(venueRefSchema.extend({ status: z.enum(VENUE_STATUSES) })),
  /** Owner bo'lsa — stadionlari bo'yicha, barcha vaqt */
  asOwner: requestFunnelSchema.nullable(),
  standingActive: count,
  lineupsAuthored: count,
  reviewsWritten: count,
  futureActiveBookings: count,
});
export type AdminUserDetailDto = z.infer<typeof adminUserDetailSchema>;

// ---------------------------------------------------------------- boshqalar

export const adminStandingRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: z.enum(STANDING_STATUSES),
  terminateReason: z.string().nullable(),
  source: z.enum(['PLAYER', 'OWNER']),
  venue: venueRefSchema,
  pitch: pitchRefSchema,
  player: adminPersonSchema.nullable(),
  guest: z.object({ name: z.string(), phone: z.string().nullable() }).nullable(),
  /** 1 = dushanba … 7 */
  weekday: z.number().int(),
  hour: z.number().int(),
  hours: z.number().int(),
  startsOn: localDateSchema,
  endsOn: localDateSchema.nullable(),
  createdAt: instant,
});
export const adminStandingPageSchema = pageOfRows(adminStandingRowSchema);
export type AdminStandingPageDto = z.infer<typeof adminStandingPageSchema>;

export const adminLineupRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: z.enum(LINEUP_ADMIN_STATUSES),
  author: adminPersonSchema.nullable(),
  venue: venueRefSchema,
  pitch: pitchRefSchema,
  startAt: instant,
  endAt: instant,
  needed: count,
  accepted: count,
  requests: z.record(z.string(), count),
  level: z.string().nullable(),
  costPerPerson: count.nullable(),
  note: z.string().nullable(),
  createdAt: instant,
});
export const adminLineupsPageSchema = pageOfRows(adminLineupRowSchema);
export type AdminLineupsPageDto = z.infer<typeof adminLineupsPageSchema>;

export const adminReviewRowSchema = z.object({
  id: z.string(),
  rating: z.number().int(),
  text: z.string().nullable(),
  status: z.enum(REVIEW_STATUSES),
  hiddenReason: z.string().nullable(),
  reports: count,
  author: adminPersonSchema.nullable(),
  venue: venueRefSchema,
  ownerReply: z.object({ text: z.string(), at: instant.nullable() }).nullable(),
  createdAt: instant,
});
export const adminReviewsPageSchema = pageOfRows(adminReviewRowSchema);
export type AdminReviewsPageDto = z.infer<typeof adminReviewsPageSchema>;

const deliveryStatsSchema = z.record(z.string(), count);

export const adminCampaignsSchema = z.object({
  campaigns: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      city: z.string().nullable(),
      venues: z.array(venueRefSchema),
      status: z.string(),
      stats: deliveryStatsSchema,
      /** MK-7: bloklash ulushi, % */
      blockRate: percent,
      createdAt: instant,
      finishedAt: instant.nullable(),
    }),
  ),
  broadcasts: z.array(
    z.object({
      id: z.string(),
      audience: z.string(),
      text: z.string(),
      hasPhoto: z.boolean(),
      createdBy: adminPersonSchema.nullable(),
      recipients: count,
      stats: deliveryStatsSchema,
      createdAt: instant,
    }),
  ),
});
export type AdminCampaignsDto = z.infer<typeof adminCampaignsSchema>;

export const adminSubscriptionRowSchema = z.object({
  venue: venueRefSchema.extend({ status: z.enum(VENUE_STATUSES) }),
  owner: adminPersonSchema.nullable(),
  plan: z.string(),
  source: z.string(),
  startsAt: instant,
  endsAt: instant,
  daysLeft: z.number().int(),
  activatedBy: adminPersonSchema.nullable(),
});
export const adminSubscriptionsPageSchema = pageOfRows(adminSubscriptionRowSchema);
export type AdminSubscriptionsPageDto = z.infer<typeof adminSubscriptionsPageSchema>;

export const adminCitiesSchema = z.array(
  z.object({
    id: z.string(),
    slug: z.string(),
    name: z.object({ uz: z.string(), ru: z.string() }),
    timeZone: z.string(),
    isActive: z.boolean(),
    districts: z.array(
      z.object({
        id: z.string(),
        name: z.object({ uz: z.string(), ru: z.string() }),
        isActive: z.boolean(),
      }),
    ),
    venues: z.record(z.enum(VENUE_STATUSES), count),
    users: count,
    landmarks: count,
  }),
);
export type AdminCitiesDto = z.infer<typeof adminCitiesSchema>;

export const adminAttentionSchema = z.object({
  pendingVenues: z.array(
    z.object({ venue: venueRefSchema, owner: adminPersonSchema.nullable(), createdAt: instant }),
  ),
  pendingRequests: z.array(adminBookingRowSchema),
  slowOwners: z.array(adminOwnerRowSchema),
  moderationQueue: count,
  expiringPremium: z.array(
    z.object({ venue: venueRefSchema, owner: adminPersonSchema.nullable(), endsAt: instant }),
  ),
});
export type AdminAttentionDto = z.infer<typeof adminAttentionSchema>;

// ---------------------------------------------------------------- amallar (body)

export const adminReasonSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type AdminReasonRequest = z.infer<typeof adminReasonSchema>;

export const adminOptionalReasonSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type AdminOptionalReasonRequest = z.infer<typeof adminOptionalReasonSchema>;

export const adminPremiumSchema = z.object({ days: z.number().int().min(1).max(366) });
export type AdminPremiumRequest = z.infer<typeof adminPremiumSchema>;

export const adminModerateReviewSchema = z.object({ visible: z.boolean() });
export type AdminModerateReviewRequest = z.infer<typeof adminModerateReviewSchema>;

/** Amal natijasi: nimaga ta'sir qildi (frontend xabarida ko'rsatiladi) */
export const adminActionResultSchema = z.object({
  ok: z.literal(true),
  /** Bekor qilingan bandlovlar soni (bloklashda) */
  cancelledBookings: count.optional(),
  /** OWNER roli berildimi (tasdiqlashda) */
  becameOwner: z.boolean().optional(),
  premiumUntil: instant.nullable().optional(),
});
export type AdminActionResultDto = z.infer<typeof adminActionResultSchema>;
