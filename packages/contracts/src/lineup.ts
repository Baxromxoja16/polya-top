import { z } from 'zod';
import { localDateSchema, objectIdSchema } from './common.js';

/** TZ 4.10: "O'yinchi qidiryapmiz" (LU-15 — REST) */

const instantSchema = z.iso.datetime();

export const LINEUP_STATUSES = ['OPEN', 'FULL', 'CLOSED', 'EXPIRED', 'CANCELLED'] as const;
export const JOIN_STATUSES = [
  'PENDING',
  'ACCEPTED',
  'DECLINED',
  'WITHDRAWN',
  'EXPIRED',
  'LEFT',
  'REMOVED',
] as const;
export const LINEUP_LEVELS = ['CASUAL', 'MEDIUM', 'STRONG'] as const;

/** Ulashish havolasidagi kod: `LU-XXXXXXX` */
export const lineupCodeSchema = z.string().regex(/^LU-[0-9A-Z]{7}$/, 'Must be a lineup code');

const reputationSchema = z.object({
  completed: z.number().int(),
  noShow: z.number().int(),
  /** TZ 4.8: "⚠️ Ishonchsiz o'yinchi" */
  unreliable: z.boolean(),
});

export const lineupRequestDtoSchema = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  size: z.number().int(),
  status: z.enum(JOIN_STATUSES),
  reputation: reputationSchema,
  /** LU-7: raqam faqat qabul qilinganda */
  phone: z.string().nullable(),
  createdAt: instantSchema,
});
export type LineupRequestDto = z.infer<typeof lineupRequestDtoSchema>;

export const lineupDtoSchema = z.object({
  id: z.string(),
  code: lineupCodeSchema,
  status: z.enum(LINEUP_STATUSES),
  needed: z.number().int(),
  seatsLeft: z.number().int(),
  level: z.enum(LINEUP_LEVELS).nullable(),
  /** Bir kishiga, so'mda (0 — tekin, null — ko'rsatilmagan) */
  costPerPerson: z.number().int().nullable(),
  note: z.string().nullable(),
  start: instantSchema,
  end: instantSchema,
  businessDate: localDateSchema,
  timeZone: z.string(),
  /** Shu paytgacha qo'shilish mumkin (o'yinga 30 daqiqa qolguncha) */
  joinDeadline: instantSchema,
  venue: z.object({ id: z.string(), name: z.string(), landmarkText: z.string() }),
  pitch: z.object({ id: z.string(), name: z.string() }),
  author: z.object({ name: z.string().nullable(), reputation: reputationSchema }),
  isAuthor: z.boolean(),
  /** Joriy foydalanuvchining shu e'londagi faol so'rovi */
  myRequest: z.object({ status: z.enum(JOIN_STATUSES), size: z.number().int() }).nullable(),
  /** LU-7: qabul qilingan qatnashchiga — e'lon egasining raqami */
  authorPhone: z.string().nullable(),
  /** Faqat e'lon egasiga: kutayotgan va qabul qilinganlar */
  requests: z.array(lineupRequestDtoSchema).nullable(),
  createdAt: instantSchema,
});
export type LineupDto = z.infer<typeof lineupDtoSchema>;

/** GET /lineups?cityId=…&range=today|tomorrow|all — LU-4 (cursor — offset) */
export const lineupFeedQuerySchema = z.object({
  cityId: objectIdSchema,
  range: z.enum(['today', 'tomorrow', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
});
export type LineupFeedQuery = z.infer<typeof lineupFeedQuerySchema>;

export const lineupFeedResponseSchema = z.object({
  items: z.array(lineupDtoSchema),
  total: z.number().int(),
  nextCursor: z.string().nullable(),
});
export type LineupFeedResponse = z.infer<typeof lineupFeedResponseSchema>;

/** POST /lineups — LU-1, LU-3 */
export const openLineupSchema = z.object({
  bookingId: objectIdSchema,
  needed: z.number().int().min(1).max(10),
  level: z.enum(LINEUP_LEVELS).nullable().optional(),
  costPerPerson: z.number().int().min(0).max(500_000).nullable().optional(),
  note: z.string().max(200).nullable().optional(),
});
export type OpenLineupRequest = z.infer<typeof openLineupSchema>;

/** PATCH /lineups/{code} — LU-10 */
export const editLineupSchema = openLineupSchema.omit({ bookingId: true }).partial();
export type EditLineupRequest = z.infer<typeof editLineupSchema>;

/** POST /lineups/{code}/requests — LU-5 */
export const joinLineupSchema = z.object({ size: z.number().int().min(1).max(3).default(1) });
export type JoinLineupRequest = z.infer<typeof joinLineupSchema>;

/** GET /me/lineups */
export const myLineupsResponseSchema = z.object({
  authored: z.array(lineupDtoSchema),
  joined: z.array(lineupDtoSchema),
});
export type MyLineupsResponse = z.infer<typeof myLineupsResponseSchema>;

/** GET/POST /me/lineup-alerts — LU-13 */
export const lineupAlertsSchema = z.object({ enabled: z.boolean() });
export type LineupAlertsDto = z.infer<typeof lineupAlertsSchema>;
