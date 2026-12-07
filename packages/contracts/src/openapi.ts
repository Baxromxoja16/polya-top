import { z } from 'zod';
import {
  adminActionResultSchema,
  adminAttentionSchema,
  adminBookingDetailSchema,
  adminBookingRowSchema,
  adminBookingsPageSchema,
  adminBookingsQuerySchema,
  adminCampaignsSchema,
  adminCitiesSchema,
  adminHeatmapSchema,
  adminLineupsPageSchema,
  adminLineupsQuerySchema,
  adminModerateReviewSchema,
  adminOptionalReasonSchema,
  adminOverviewSchema,
  adminOwnerRowSchema,
  adminOwnersPageSchema,
  adminOwnersQuerySchema,
  adminPeriodQuerySchema,
  adminPersonSchema,
  adminPremiumSchema,
  adminReasonSchema,
  adminReviewsPageSchema,
  adminReviewsQuerySchema,
  adminStandingPageSchema,
  adminStandingQuerySchema,
  adminSubscriptionsPageSchema,
  adminSubscriptionsQuerySchema,
  adminTimeseriesSchema,
  adminUserDetailSchema,
  adminUserRowSchema,
  adminUsersPageSchema,
  adminUsersQuerySchema,
  adminVenueDetailSchema,
  adminVenueRowSchema,
  adminVenueStatsQuerySchema,
  adminVenuesPageSchema,
  adminVenuesQuerySchema,
  gamesSchema,
  requestFunnelSchema,
} from './admin.js';
import {
  loginCodeRequestSchema,
  meSchema,
  refreshRequestSchema,
  telegramAuthRequestSchema,
  tokenPairSchema,
} from './auth.js';
import {
  bookingDtoSchema,
  createBookingResponseSchema,
  createBookingSchema,
  idempotencyKeySchema,
  myBookingsQuerySchema,
  myBookingsResponseSchema,
  pitchSlotsSchema,
  slotDtoSchema,
  slotsQuerySchema,
} from './booking.js';
import {
  cityDtoSchema,
  pitchDtoSchema,
  venueCardSchema,
  venueListItemSchema,
  venueSearchQuerySchema,
  venueSearchResponseSchema,
} from './catalog.js';
import { geoPointSchema, localizedTextSchema, moneySchema } from './common.js';
import {
  editLineupSchema,
  joinLineupSchema,
  lineupAlertsSchema,
  lineupDtoSchema,
  lineupFeedQuerySchema,
  lineupFeedResponseSchema,
  myLineupsResponseSchema,
  openLineupSchema,
} from './lineup.js';
import { PROBLEM_JSON_CONTENT_TYPE, problemDetailsSchema } from './problem-details.js';

/**
 * TZ 7.7: OpenAPI 3.1 hujjati shu reyestrdan avtomatik quriladi — sxemalar controller'lar
 * tekshiradigan Zod sxemalarining O'ZI. e2e test har bir Nest route'i shu yerda borligini tekshiradi.
 */

type Method = 'get' | 'post' | 'patch';

/** Xato: HTTP status → mumkin bo'lgan barqaror `code`lar */
type Problems = Partial<Record<400 | 401 | 403 | 404 | 409 | 422 | 503, readonly string[]>>;

export interface ApiRoute {
  method: Method;
  /** Prefikssiz, OpenAPI uslubida: `/venues/{idOrSlug}` */
  path: string;
  operationId: string;
  summary: string;
  tag: 'auth' | 'catalog' | 'booking' | 'lineup' | 'admin';
  auth?: boolean;
  query?: z.ZodType;
  body?: z.ZodType;
  idempotent?: boolean;
  /** Muvaffaqiyatli javob; `null` — 204 tanasiz */
  response: { status: 200 | 201 | 204; schema: z.ZodType | null };
  problems?: Problems;
}

const AUTH_PROBLEMS = { 401: ['UNAUTHORIZED', 'TOKEN_EXPIRED'], 403: ['ACCOUNT_BLOCKED'] } as const;

export const API_ROUTES: readonly ApiRoute[] = [
  {
    method: 'post',
    path: '/auth/telegram',
    operationId: 'signInWithTelegram',
    summary: 'Telegram WebApp initData bilan kirish (ID-7)',
    tag: 'auth',
    body: telegramAuthRequestSchema,
    response: { status: 200, schema: tokenPairSchema },
    problems: {
      400: ['VALIDATION_FAILED'],
      401: ['INIT_DATA_INVALID', 'INIT_DATA_EXPIRED'],
      403: ['ACCOUNT_BLOCKED'],
      503: ['AUTH_UNAVAILABLE'],
    },
  },
  {
    method: 'post',
    path: '/auth/code',
    operationId: 'signInWithCode',
    summary: 'Bot bergan bir martalik kod bilan kirish (brauzer, frontend TZ 2.1)',
    tag: 'auth',
    body: loginCodeRequestSchema,
    response: { status: 200, schema: tokenPairSchema },
    problems: {
      400: ['VALIDATION_FAILED'],
      401: ['LOGIN_CODE_INVALID'],
      403: ['ACCOUNT_BLOCKED'],
    },
  },
  {
    method: 'post',
    path: '/auth/refresh',
    operationId: 'refreshTokens',
    summary: 'Refresh token rotatsiyasi',
    tag: 'auth',
    body: refreshRequestSchema,
    response: { status: 200, schema: tokenPairSchema },
    problems: { 400: ['VALIDATION_FAILED'], 401: ['REFRESH_INVALID'], 403: ['ACCOUNT_BLOCKED'] },
  },
  {
    method: 'post',
    path: '/auth/logout',
    operationId: 'logout',
    summary: 'Barcha qurilmalardan chiqish',
    tag: 'auth',
    auth: true,
    response: { status: 204, schema: null },
    problems: { 401: AUTH_PROBLEMS[401] },
  },
  {
    method: 'get',
    path: '/me',
    operationId: 'getMe',
    summary: 'Joriy foydalanuvchi',
    tag: 'auth',
    auth: true,
    response: { status: 200, schema: meSchema },
    problems: AUTH_PROBLEMS,
  },
  {
    method: 'get',
    path: '/cities',
    operationId: 'listCities',
    summary: 'Faol shaharlar va hududlar',
    tag: 'catalog',
    response: { status: 200, schema: z.array(cityDtoSchema) },
  },
  {
    method: 'get',
    path: '/venues',
    operationId: 'searchVenues',
    summary: 'Stadion qidirish: matn/orientir, hudud, yaqinlik (VC-4)',
    tag: 'catalog',
    query: venueSearchQuerySchema,
    response: { status: 200, schema: venueSearchResponseSchema },
    problems: { 400: ['VALIDATION_FAILED', 'CURSOR_INVALID'] },
  },
  {
    method: 'get',
    path: '/venues/{idOrSlug}',
    operationId: 'getVenue',
    summary: 'Stadion kartochkasi',
    tag: 'catalog',
    response: { status: 200, schema: venueCardSchema },
    problems: { 404: ['VENUE_NOT_FOUND'] },
  },
  {
    method: 'get',
    path: '/pitches/{pitchId}/slots',
    operationId: 'getPitchSlots',
    summary: "Maydonning bir kunlik vaqt to'ri (SP-8)",
    tag: 'catalog',
    query: slotsQuerySchema,
    response: { status: 200, schema: pitchSlotsSchema },
    problems: {
      400: ['VALIDATION_FAILED'],
      404: ['PITCH_NOT_FOUND'],
      422: ['INVALID_LOCAL_DATE', 'BEYOND_HORIZON'],
    },
  },
  {
    method: 'post',
    path: '/bookings',
    operationId: 'createBooking',
    summary: "Bandlov so'rovi (BK-1). Bir xil Idempotency-Key — bir xil natija",
    tag: 'booking',
    auth: true,
    idempotent: true,
    body: createBookingSchema,
    response: { status: 201, schema: createBookingResponseSchema },
    problems: {
      400: ['VALIDATION_FAILED', 'IDEMPOTENCY_KEY_REQUIRED'],
      401: AUTH_PROBLEMS[401],
      403: ['ACCOUNT_BLOCKED', 'PHONE_REQUIRED', 'RESTRICTED'],
      404: ['NOT_AVAILABLE'],
      409: [
        'SLOT_TAKEN',
        'QUEUE_FULL',
        'DUPLICATE',
        'PLAYER_OVERLAP',
        'TOO_MANY_PENDING',
        'IDEMPOTENCY_IN_PROGRESS',
      ],
      422: [
        'NO_SCHEDULE',
        'OUTSIDE_HOURS',
        'TOO_SOON',
        'BEYOND_HORIZON',
        'TOO_LONG',
        'IDEMPOTENCY_KEY_REUSED',
      ],
    },
  },
  {
    method: 'get',
    path: '/bookings',
    operationId: 'listMyBookings',
    summary: 'Mening bandlovlarim (BK-12)',
    tag: 'booking',
    auth: true,
    query: myBookingsQuerySchema,
    response: { status: 200, schema: myBookingsResponseSchema },
    problems: { 400: ['VALIDATION_FAILED'], ...AUTH_PROBLEMS },
  },
  {
    method: 'get',
    path: '/bookings/{id}',
    operationId: 'getMyBooking',
    summary: 'Bitta bandlov (faqat o‘zimniki)',
    tag: 'booking',
    auth: true,
    response: { status: 200, schema: bookingDtoSchema },
    problems: { ...AUTH_PROBLEMS, 404: ['BOOKING_NOT_FOUND'] },
  },
  {
    method: 'post',
    path: '/bookings/{id}/cancel',
    operationId: 'cancelMyBooking',
    summary: 'Bandlovni bekor qilish (BK-5)',
    tag: 'booking',
    auth: true,
    response: { status: 200, schema: bookingDtoSchema },
    problems: {
      ...AUTH_PROBLEMS,
      404: ['BOOKING_NOT_FOUND'],
      409: ['BOOKING_ALREADY_HANDLED', 'STANDING_SKIP_LIMIT'],
    },
  },
  ...lineupRoutes(),
  ...adminRoutes(),
];

/** TZ 4.10, LU-15: "O'yinchi qidiryapmiz". `code` — bot bilan bir xil xato kodlari */
function lineupRoutes(): ApiRoute[] {
  const change = (
    path: string,
    operationId: string,
    summary: string,
    conflicts: readonly string[],
  ): ApiRoute => ({
    method: 'post',
    path,
    operationId,
    summary,
    tag: 'lineup',
    auth: true,
    response: { status: 200, schema: lineupDtoSchema },
    problems: {
      ...AUTH_PROBLEMS,
      403: ['ACCOUNT_BLOCKED', 'FORBIDDEN'],
      404: ['LINEUP_NOT_FOUND'],
      409: conflicts,
    },
  });
  const decision = (action: string, summary: string, conflicts: readonly string[]) =>
    change(
      `/lineups/{code}/requests/{userId}/${action}`,
      `${action}LineupRequest`,
      summary,
      conflicts,
    );
  return [
    {
      method: 'get',
      path: '/lineups',
      operationId: 'listLineups',
      summary: "Shahardagi ochiq e'lonlar, boshlanish vaqti bo'yicha (LU-4)",
      tag: 'lineup',
      auth: true,
      query: lineupFeedQuerySchema,
      response: { status: 200, schema: lineupFeedResponseSchema },
      problems: { 400: ['VALIDATION_FAILED'], ...AUTH_PROBLEMS },
    },
    {
      method: 'post',
      path: '/lineups',
      operationId: 'openLineup',
      summary: "Tasdiqlangan bandlov uchun e'lon berish (LU-1, LU-3)",
      tag: 'lineup',
      auth: true,
      body: openLineupSchema,
      response: { status: 201, schema: lineupDtoSchema },
      problems: {
        400: ['VALIDATION_FAILED'],
        ...AUTH_PROBLEMS,
        409: ['TOO_MANY_OPEN', 'ALREADY_OPEN'],
        422: ['NOT_ELIGIBLE', 'TOO_LATE', 'INVALID_NOTE', 'INVALID'],
      },
    },
    {
      method: 'get',
      path: '/lineups/{code}',
      operationId: 'getLineup',
      summary: "Bitta e'lon (ulashish havolasi kodi bilan)",
      tag: 'lineup',
      auth: true,
      response: { status: 200, schema: lineupDtoSchema },
      problems: { ...AUTH_PROBLEMS, 404: ['LINEUP_NOT_FOUND'] },
    },
    {
      method: 'patch',
      path: '/lineups/{code}',
      operationId: 'editLineup',
      summary: "E'lonni tahrirlash — faqat egasi (LU-10)",
      tag: 'lineup',
      auth: true,
      body: editLineupSchema,
      response: { status: 200, schema: lineupDtoSchema },
      problems: {
        400: ['VALIDATION_FAILED'],
        ...AUTH_PROBLEMS,
        403: ['ACCOUNT_BLOCKED', 'FORBIDDEN'],
        404: ['LINEUP_NOT_FOUND'],
        409: ['NOT_OPEN'],
        422: ['BELOW_ACCEPTED', 'INVALID_NOTE', 'INVALID'],
      },
    },
    change('/lineups/{code}/close', 'closeLineup', "E'lonni yopish (LU-11)", ['NOT_OPEN']),
    {
      method: 'post',
      path: '/lineups/{code}/requests',
      operationId: 'joinLineup',
      summary: "Qo'shilish so'rovi (LU-5)",
      tag: 'lineup',
      auth: true,
      body: joinLineupSchema,
      response: { status: 201, schema: lineupDtoSchema },
      problems: {
        400: ['VALIDATION_FAILED'],
        ...AUTH_PROBLEMS,
        403: ['ACCOUNT_BLOCKED', 'PHONE_REQUIRED', 'RESTRICTED'],
        404: ['LINEUP_NOT_FOUND'],
        409: [
          'NOT_OPEN',
          'NO_SEATS',
          'OWN_LINEUP',
          'ALREADY_REQUESTED',
          'NOT_ALLOWED_AGAIN',
          'PLAYER_OVERLAP',
          'TOO_MANY_PENDING',
        ],
        422: ['TOO_LATE', 'INVALID'],
      },
    },
    change('/lineups/{code}/withdraw', 'withdrawLineupRequest', "So'rovni qaytarib olish (LU-8)", [
      'NOT_PENDING',
    ]),
    change('/lineups/{code}/leave', 'leaveLineup', "O'yindan chiqish (LU-9)", [
      'NOT_OPEN',
      'NOT_ACCEPTED',
    ]),
    decision('accept', 'Qabul qilish — raqamlar almashinadi (LU-7)', ['NOT_OPEN', 'NOT_PENDING']),
    decision('decline', 'Rad etish (LU-7)', ['NOT_PENDING']),
    decision('remove', "Ro'yxatdan chiqarish (LU-9)", ['NOT_OPEN', 'NOT_ACCEPTED']),
    {
      method: 'get',
      path: '/me/lineups',
      operationId: 'listMyLineups',
      summary: "Mening e'lonlarim va qo'shilgan o'yinlarim",
      tag: 'lineup',
      auth: true,
      response: { status: 200, schema: myLineupsResponseSchema },
      problems: AUTH_PROBLEMS,
    },
    {
      method: 'get',
      path: '/me/lineup-alerts',
      operationId: 'getLineupAlerts',
      summary: '"Odam kerak" xabarlari holati (LU-13)',
      tag: 'lineup',
      auth: true,
      response: { status: 200, schema: lineupAlertsSchema },
      problems: AUTH_PROBLEMS,
    },
    {
      method: 'post',
      path: '/me/lineup-alerts',
      operationId: 'setLineupAlerts',
      summary: '"Odam kerak" xabarlarini yoqish/o\'chirish (LU-13)',
      tag: 'lineup',
      auth: true,
      body: lineupAlertsSchema,
      response: { status: 200, schema: lineupAlertsSchema },
      problems: { 400: ['VALIDATION_FAILED'], ...AUTH_PROBLEMS },
    },
  ];
}

/** Admin web paneli (frontend TZ 4.2): `ADMIN` roli + `ADMIN_TELEGRAM_IDS` */
function adminRoutes(): ApiRoute[] {
  const problems = {
    400: ['VALIDATION_FAILED'],
    401: AUTH_PROBLEMS[401],
    403: ['ACCOUNT_BLOCKED', 'FORBIDDEN'],
  } as const;
  const read = (
    path: string,
    operationId: string,
    summary: string,
    schema: z.ZodType,
    query?: z.ZodType,
    notFound?: string,
  ): ApiRoute => ({
    method: 'get',
    path: `/admin${path}`,
    operationId,
    summary,
    tag: 'admin',
    auth: true,
    ...(query ? { query } : {}),
    response: { status: 200, schema },
    problems: notFound ? { ...problems, 404: [notFound] } : problems,
  });
  const act = (
    path: string,
    operationId: string,
    summary: string,
    opts: { body?: z.ZodType; notFound: string; conflicts?: readonly string[] },
  ): ApiRoute => ({
    method: 'post',
    path: `/admin${path}`,
    operationId,
    summary,
    tag: 'admin',
    auth: true,
    ...(opts.body ? { body: opts.body } : {}),
    response: { status: 200, schema: adminActionResultSchema },
    problems: {
      ...problems,
      404: [opts.notFound],
      ...(opts.conflicts ? { 409: opts.conflicts } : {}),
    },
  });
  const period = adminPeriodQuerySchema;
  return [
    read(
      '/overview',
      'adminOverview',
      "KPI: foydalanuvchilar, stadionlar, so'rovlar voronkasi, o'yinlar",
      adminOverviewSchema,
      period,
    ),
    read(
      '/timeseries',
      'adminTimeseries',
      'Kunlik qatorlar',
      adminTimeseriesSchema,
      adminVenueStatsQuerySchema,
    ),
    read(
      '/heatmap',
      'adminHeatmap',
      'Gavjum soatlar: hafta kuni × soat',
      adminHeatmapSchema,
      adminVenueStatsQuerySchema,
    ),
    read('/attention', 'adminAttention', 'Diqqat talab qiladiganlar', adminAttentionSchema),
    read(
      '/venues',
      'adminListVenues',
      "Stadionlar va ularning so'rovlarga munosabati",
      adminVenuesPageSchema,
      adminVenuesQuerySchema,
    ),
    read(
      '/venues/{id}',
      'adminGetVenue',
      'Stadion kartochkasi',
      adminVenueDetailSchema,
      period,
      'VENUE_NOT_FOUND',
    ),
    read(
      '/owners',
      'adminListOwners',
      "Egalar: so'rovlarga javob, javobsizlik, javob vaqti",
      adminOwnersPageSchema,
      adminOwnersQuerySchema,
    ),
    read(
      '/bookings',
      'adminListBookings',
      "Bandlovlar va so'rovlar",
      adminBookingsPageSchema,
      adminBookingsQuerySchema,
    ),
    read(
      '/bookings/{id}',
      'adminGetBooking',
      'Bandlov kartochkasi va holat tarixi (audit)',
      adminBookingDetailSchema,
      undefined,
      'BOOKING_NOT_FOUND',
    ),
    read(
      '/users',
      'adminListUsers',
      'Foydalanuvchilar',
      adminUsersPageSchema,
      adminUsersQuerySchema,
    ),
    read(
      '/users/{id}',
      'adminGetUser',
      'Foydalanuvchi kartochkasi',
      adminUserDetailSchema,
      undefined,
      'USER_NOT_FOUND',
    ),
    read(
      '/standing',
      'adminListStanding',
      'Doimiy bronlar',
      adminStandingPageSchema,
      adminStandingQuerySchema,
    ),
    read(
      '/lineups',
      'adminListLineups',
      "O'yinchi qidiryapmiz e'lonlari",
      adminLineupsPageSchema,
      adminLineupsQuerySchema,
    ),
    read(
      '/reviews',
      'adminListReviews',
      'Sharhlar va moderatsiya navbati',
      adminReviewsPageSchema,
      adminReviewsQuerySchema,
    ),
    read(
      '/campaigns',
      'adminListCampaigns',
      'Marketing kampaniyalari va Ownerlarga xabarlar',
      adminCampaignsSchema,
    ),
    read(
      '/subscriptions',
      'adminListSubscriptions',
      'PREMIUM obunalar',
      adminSubscriptionsPageSchema,
      adminSubscriptionsQuerySchema,
    ),
    read(
      '/cities',
      'adminListCities',
      "Shaharlar, hududlar va ular bo'yicha sonlar",
      adminCitiesSchema,
    ),
    act('/venues/{id}/approve', 'adminApproveVenue', 'Stadionni (arizani) tasdiqlash — VC-1', {
      notFound: 'VENUE_NOT_FOUND',
      conflicts: ['ALREADY_HANDLED'],
    }),
    act('/venues/{id}/reject', 'adminRejectVenue', 'Stadionni (arizani) rad etish — VC-1', {
      body: adminOptionalReasonSchema,
      notFound: 'VENUE_NOT_FOUND',
      conflicts: ['ALREADY_HANDLED'],
    }),
    act(
      '/venues/{id}/block',
      'adminBlockVenue',
      'Stadionni bloklash, kelgusi bandlovlar bekor — EC-B10',
      { body: adminReasonSchema, notFound: 'VENUE_NOT_FOUND', conflicts: ['ALREADY_HANDLED'] },
    ),
    act('/venues/{id}/unblock', 'adminUnblockVenue', 'Stadionni blokdan chiqarish', {
      notFound: 'VENUE_NOT_FOUND',
      conflicts: ['ALREADY_HANDLED'],
    }),
    act(
      '/venues/{id}/premium',
      'adminExtendPremium',
      "PREMIUM'ni uzaytirish (4.9, qo'lda to'lov)",
      { body: adminPremiumSchema, notFound: 'VENUE_NOT_FOUND' },
    ),
    act('/users/{id}/block', 'adminBlockUser', 'Foydalanuvchini bloklash — EC-B11, LU-14', {
      body: adminReasonSchema,
      notFound: 'USER_NOT_FOUND',
      conflicts: ['IS_ADMIN', 'NO_CHANGE'],
    }),
    act('/users/{id}/unblock', 'adminUnblockUser', 'Foydalanuvchini blokdan chiqarish', {
      notFound: 'USER_NOT_FOUND',
      conflicts: ['NO_CHANGE'],
    }),
    act('/reviews/{id}/moderate', 'adminModerateReview', "Sharhni ko'rsatish/yashirish — RV-6", {
      body: adminModerateReviewSchema,
      notFound: 'REVIEW_NOT_FOUND',
    }),
  ];
}

/** `components.schemas` ga chiqadigan nomli sxemalar (qolganlari joyida yoziladi) */
const COMPONENTS: Record<string, z.ZodType> = {
  Money: moneySchema,
  LocalizedText: localizedTextSchema,
  GeoPoint: geoPointSchema,
  ProblemDetails: problemDetailsSchema,
  TokenPair: tokenPairSchema,
  Me: meSchema,
  City: cityDtoSchema,
  VenueListItem: venueListItemSchema,
  VenueSearchResponse: venueSearchResponseSchema,
  Pitch: pitchDtoSchema,
  VenueCard: venueCardSchema,
  Slot: slotDtoSchema,
  PitchSlots: pitchSlotsSchema,
  CreateBookingRequest: createBookingSchema,
  CreateBookingResponse: createBookingResponseSchema,
  Booking: bookingDtoSchema,
  MyBookingsResponse: myBookingsResponseSchema,
  Lineup: lineupDtoSchema,
  LineupFeedResponse: lineupFeedResponseSchema,
  OpenLineupRequest: openLineupSchema,
  AdminPerson: adminPersonSchema,
  RequestFunnel: requestFunnelSchema,
  Games: gamesSchema,
  AdminOverview: adminOverviewSchema,
  AdminTimeseries: adminTimeseriesSchema,
  AdminHeatmap: adminHeatmapSchema,
  AdminAttention: adminAttentionSchema,
  AdminBookingRow: adminBookingRowSchema,
  AdminBookingsPage: adminBookingsPageSchema,
  AdminBookingDetail: adminBookingDetailSchema,
  AdminVenueRow: adminVenueRowSchema,
  AdminVenuesPage: adminVenuesPageSchema,
  AdminVenueDetail: adminVenueDetailSchema,
  AdminOwnerRow: adminOwnerRowSchema,
  AdminOwnersPage: adminOwnersPageSchema,
  AdminUserRow: adminUserRowSchema,
  AdminUsersPage: adminUsersPageSchema,
  AdminUserDetail: adminUserDetailSchema,
  AdminStandingPage: adminStandingPageSchema,
  AdminLineupsPage: adminLineupsPageSchema,
  AdminReviewsPage: adminReviewsPageSchema,
  AdminCampaigns: adminCampaignsSchema,
  AdminSubscriptionsPage: adminSubscriptionsPageSchema,
  AdminCities: adminCitiesSchema,
  AdminActionResult: adminActionResultSchema,
};

type Json = Record<string, unknown>;

const REF = (id: string) => `#/components/schemas/${id}`;

export function buildOpenApiDocument(opts: { serverUrl: string; version: string }): Json {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(COMPONENTS)) registry.add(schema, { id });
  const ids = new Map(Object.entries(COMPONENTS).map(([id, s]) => [s as z.ZodType, id]));

  const toSchema = (schema: z.ZodType, io: 'input' | 'output'): Json => {
    const known = ids.get(schema);
    if (known) return { $ref: REF(known) };
    const {
      $schema: _,
      $defs: __,
      ...rest
    } = z.toJSONSchema(schema, {
      io,
      metadata: registry,
      unrepresentable: 'any',
    }) as Json;
    // Nomli ichki sxemalar `$defs`da emas, components'da turadi
    return JSON.parse(
      JSON.stringify(rest).replaceAll('"#/$defs/', '"#/components/schemas/'),
    ) as Json;
  };

  const components = z.toJSONSchema(registry, {
    io: 'output',
    uri: REF,
    unrepresentable: 'any',
  }).schemas as Record<string, Json>;
  for (const s of Object.values(components)) {
    delete s.$schema;
    delete s.$id;
  }

  const paths: Record<string, Record<string, Json>> = {};
  for (const route of API_ROUTES) {
    const parameters: Json[] = [];
    for (const [, name] of route.path.matchAll(/\{(\w+)\}/g)) {
      parameters.push({ name, in: 'path', required: true, schema: { type: 'string' } });
    }
    if (route.query) {
      const q = toSchema(route.query, 'input') as {
        properties?: Record<string, Json>;
        required?: string[];
      };
      for (const [name, schema] of Object.entries(q.properties ?? {})) {
        parameters.push({
          name,
          in: 'query',
          required: q.required?.includes(name) ?? false,
          schema,
        });
      }
    }
    if (route.idempotent) {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description:
          '24 soat ichida bir xil kalit + bir xil tana — bir xil javob (Idempotent-Replayed: true)',
        schema: toSchema(idempotencyKeySchema, 'input'),
      });
    }

    const responses: Json = {};
    responses[String(route.response.status)] = route.response.schema
      ? {
          description: 'OK',
          content: { 'application/json': { schema: toSchema(route.response.schema, 'output') } },
        }
      : { description: 'No Content' };
    // TZ 6, EC-D4: har bir route'da daqiqalik limit (javobda `Retry-After`)
    for (const [status, codes] of Object.entries({ ...route.problems, 429: ['RATE_LIMITED'] })) {
      responses[status] = {
        description: `Problem: ${codes.join(', ')}`,
        content: { [PROBLEM_JSON_CONTENT_TYPE]: { schema: { $ref: REF('ProblemDetails') } } },
        'x-problem-codes': codes,
      };
    }

    const operation: Json = {
      operationId: route.operationId,
      summary: route.summary,
      tags: [route.tag],
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(route.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: toSchema(route.body, 'input') } },
            },
          }
        : {}),
      responses,
      ...(route.auth ? { security: [{ bearer: [] }] } : {}),
    };
    paths[route.path] ??= {};
    (paths[route.path] as Record<string, Json>)[route.method] = operation;
  }

  return {
    openapi: '3.1.1',
    info: {
      title: 'Polya.top API',
      version: opts.version,
      description:
        'TZ 7.7: web-app (Telegram Mini App) uchun REST. Xatolar — RFC 9457 Problem Details; ' +
        "`code` maydoni barqaror, matn frontendda tanlanadi. Pagination — shaffof bo'lmagan cursor.",
    },
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    servers: [{ url: opts.serverUrl }],
    tags: [
      { name: 'auth', description: 'Kirish va sessiya (ID-7)' },
      { name: 'catalog', description: 'Shaharlar, stadionlar, bo‘sh vaqtlar' },
      { name: 'booking', description: 'O‘yinchi bandlovlari' },
      { name: 'lineup', description: 'O‘yinchi qidiryapmiz: e’lonlar va qo‘shilish (TZ 4.10)' },
      { name: 'admin', description: 'Admin web paneli: statistika va nazorat (frontend TZ)' },
    ],
    paths,
    components: {
      schemas: components,
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
  };
}
