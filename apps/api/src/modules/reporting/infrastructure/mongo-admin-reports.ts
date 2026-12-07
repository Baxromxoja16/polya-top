import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import {
  type AdminAttentionDto,
  type AdminBookingDetailDto,
  type AdminBookingRowDto,
  type AdminBookingsPageDto,
  type AdminBookingsQuery,
  type AdminCampaignsDto,
  type AdminCitiesDto,
  type AdminHeatmapDto,
  type AdminLineupsPageDto,
  type AdminLineupsQuery,
  type AdminOverviewDto,
  type AdminOwnerRowDto,
  type AdminOwnersPageDto,
  type AdminOwnersQuery,
  type AdminPeriodQuery,
  type AdminReviewsPageDto,
  type AdminReviewsQuery,
  type AdminStandingPageDto,
  type AdminStandingQuery,
  type AdminSubscriptionsPageDto,
  type AdminSubscriptionsQuery,
  type AdminTimeseriesDto,
  type AdminUserDetailDto,
  type AdminUserRowDto,
  type AdminUsersPageDto,
  type AdminUsersQuery,
  type AdminVenueDetailDto,
  type AdminVenueRowDto,
  type AdminVenueStatsQuery,
  type AdminVenuesPageDto,
  type AdminVenuesQuery,
  type PersonDto,
  VENUE_STATUSES,
} from '@polya/contracts';
import { Clock } from '@polya/shared-kernel';
import { type Connection, type mongo, Types } from 'mongoose';
import { AdminReports } from '../application/admin-reports.js';
import {
  EMPTY_FUNNEL,
  EMPTY_GAMES,
  type FunnelCounts,
  type GamesCounts,
  toFunnel,
  toGames,
} from '../application/funnel.js';
import {
  DEFAULT_TIME_ZONE,
  daysOf,
  type Period,
  previousPeriod,
  resolvePeriod,
} from '../application/period.js';
import {
  bookingFacts,
  COLLECTIONS,
  escapeRegex,
  funnelGroup,
  GAME_STATUSES,
  gamesGroup,
  unwrapPercentile,
} from './pipelines.js';

type Id = Types.ObjectId;
type Filter = mongo.Document;
type VenueStatus = (typeof VENUE_STATUSES)[number];

// ---------------------------------------------------------------- xom hujjatlar (faqat o'qiladigan maydonlar)

interface UserDoc {
  _id: Id;
  telegramId: number;
  firstName: string;
  lastName: string | null;
  username: string | null;
  customName: string | null;
  phone: string | null;
  phoneVerifiedAt: Date | null;
  cityId: string | null;
  language: string;
  roles: string[];
  status: string;
  botBlocked: boolean;
  botBlockedAt: Date | null;
  marketingOptOut: boolean;
  createdAt: Date;
}

interface VenueDoc {
  _id: Id;
  ownerId: Id;
  slug: string;
  name: string;
  landmarkText: string;
  cityId: Id;
  districtId: Id | null;
  location: { coordinates: [number, number] } | null;
  description: string | null;
  phones: string[];
  amenities: string[];
  photos: string[];
  ratingAvg: number;
  ratingCount: number;
  staffIds?: Id[];
  status: VenueStatus;
  rejectReason: string | null;
  approvedAt: Date | null;
  completeness: number;
  createdAt: Date;
}

interface BookingDoc {
  _id: Id;
  code: string;
  pitchId: Id;
  venueId: Id;
  ownerId: Id;
  playerId: Id | null;
  guest: { name: string; phone: string | null } | null;
  source: string;
  start: Date;
  end: Date;
  businessDate: string;
  price: number;
  status: AdminBookingRowDto['status'];
  rejectReason: 'OWNER' | 'SLOT_TAKEN' | null;
  note: string | null;
  expiresAt: Date | null;
  lateCancel: boolean;
  history: { at: Date; from: string | null; to: string; by: string | null; note: string | null }[];
  createdAt: Date;
  seriesId?: Id | null;
  // bookingFacts
  origin: AdminBookingRowDto['origin'];
  decision: { at: Date; by: string } | null;
  responseMin: number | null;
}

interface SubscriptionPeriodDoc {
  plan: string;
  startsAt: Date;
  endsAt: Date;
  source: string;
  activatedBy: string | null;
}

interface CityDoc {
  _id: Id;
  slug: string;
  name: { uz: string; ru: string };
  timezone: string;
  isActive: boolean;
  order: number;
  districts: { _id: Id; name: { uz: string; ru: string }; isActive: boolean }[];
}

type FunnelRow = Partial<FunnelCounts> & {
  _id: unknown;
  lastRequestAt?: Date | null;
  lastDecisionAt?: Date | null;
};
type GamesRow = Partial<GamesCounts> & { _id: unknown };

// ---------------------------------------------------------------- yordamchilar

const isId = (v: unknown): v is string => typeof v === 'string' && Types.ObjectId.isValid(v);
const oid = (v: string) => new Types.ObjectId(v);
const key = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const range = (p: Period) => ({ $gte: p.start, $lt: p.end });
const DAY_MS = 86_400_000;

const emptyStatuses = (): Record<VenueStatus, number> =>
  Object.fromEntries(VENUE_STATUSES.map((s) => [s, 0])) as Record<VenueStatus, number>;

function displayName(u: UserDoc): string {
  const full = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  return u.customName?.trim() || full || (u.username ? `@${u.username}` : `#${u.telegramId}`);
}

function toPerson(u: UserDoc): PersonDto {
  return {
    id: u._id.toHexString(),
    name: displayName(u),
    username: u.username,
    phone: u.phone,
    telegramId: u.telegramId,
  };
}

function compare(a: number | string | null, b: number | string | null): number {
  // `null` (ma'lumot yo'q) har doim oxirida
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return typeof a === 'string' && typeof b === 'string'
    ? a.localeCompare(b)
    : Number(a) - Number(b);
}

function page<T>(rows: T[], q: { limit: number; offset: number }) {
  return {
    items: rows.slice(q.offset, q.offset + q.limit),
    total: rows.length,
    limit: q.limit,
    offset: q.offset,
  };
}

function sortRows<T>(
  rows: T[],
  value: (row: T) => number | string | null,
  order: 'asc' | 'desc',
): T[] {
  const dir = order === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null || vb === null) return compare(va, vb);
    return dir * compare(va, vb);
  });
}

/** Faol PREMIUM: hozir amal qilayotgan davr bo'lsa — eng uzoq tugash vaqti (uzaytirishlar bilan) */
function premiumUntil(history: SubscriptionPeriodDoc[] | undefined, now: Date): Date | null {
  const premium = (history ?? []).filter((p) => p.plan === 'PREMIUM');
  if (!premium.some((p) => p.startsAt <= now && now < p.endsAt)) return null;
  return premium.reduce<Date | null>((max, p) => (!max || p.endsAt > max ? p.endsAt : max), null);
}

/**
 * ADR-0007: admin hisobotlari — kolleksiyalarni faqat O'QIYDI (aggregation pipeline'lar).
 * Yozish hech qachon shu yerdan bo'lmaydi: amallar egasi bo'lgan kontekst servisi orqali.
 */
@Injectable()
export class MongoAdminReports extends AdminReports {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly clock: Clock,
  ) {
    super();
  }

  private col(name: (typeof COLLECTIONS)[keyof typeof COLLECTIONS]) {
    const db = this.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    return db.collection(name);
  }

  // ============================================================== umumiy ko'rinish

  async overview(q: AdminPeriodQuery): Promise<AdminOverviewDto> {
    const now = this.clock.now();
    const period = resolvePeriod(q, now, await this.timeZoneOf(q.cityId));
    const prev = previousPeriod(period);
    const scope = await this.bookingScope(q);
    const users = this.col(COLLECTIONS.users);
    const userScope: Filter = q.cityId ? { cityId: q.cityId } : {};
    const venueScope: Filter = q.cityId ? { cityId: oid(q.cityId) } : {};
    const scopedVenueIds = q.cityId ? await this.venueIdsOfCity(q.cityId) : null;
    const venueIn: Filter = scopedVenueIds ? { venueId: { $in: scopedVenueIds } } : {};

    const [
      funnel,
      funnelPrev,
      games,
      gamesPrev,
      userCounts,
      venueStatuses,
      newVenues,
      premium,
      pending,
      reviews,
      lineups,
      standing,
    ] = await Promise.all([
      this.funnelBy(null, period, scope).then((m) => m.get('')),
      this.funnelBy(null, prev, scope).then((m) => m.get('')),
      this.gamesBy(null, period, scope).then((m) => m.get('')),
      this.gamesBy(null, prev, scope).then((m) => m.get('')),
      Promise.all([
        users.countDocuments(userScope),
        users.countDocuments({ ...userScope, createdAt: range(period) }),
        users.countDocuments({ ...userScope, createdAt: range(prev) }),
        users.countDocuments({ ...userScope, phone: { $type: 'string' } }),
        users.countDocuments({ ...userScope, roles: 'OWNER' }),
        users.countDocuments({ ...userScope, roles: 'STAFF' }),
        users.countDocuments({ ...userScope, status: 'BLOCKED' }),
        users.countDocuments({ ...userScope, botBlocked: true }),
      ]),
      this.col(COLLECTIONS.venues)
        .aggregate<{ _id: VenueStatus; n: number }>([
          { $match: venueScope },
          { $group: { _id: '$status', n: { $sum: 1 } } },
        ])
        .toArray(),
      this.col(COLLECTIONS.venues).countDocuments({ ...venueScope, createdAt: range(period) }),
      this.premiumVenueIds(now).then(
        (ids) =>
          ids.filter((id) => !scopedVenueIds || scopedVenueIds.some((v) => v.equals(id))).length,
      ),
      this.col(COLLECTIONS.bookings)
        .aggregate<{ total: number; soon: number; oldest: Date | null }>([
          { $match: { ...scope, status: 'PENDING' } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              soon: {
                $sum: {
                  $cond: [{ $lte: ['$expiresAt', new Date(now.getTime() + 10 * 60_000)] }, 1, 0],
                },
              },
              oldest: { $min: '$createdAt' },
            },
          },
        ])
        .next(),
      Promise.all([
        this.col(COLLECTIONS.reviews)
          .aggregate<{ n: number; avg: number | null }>([
            { $match: { ...venueIn, createdAt: range(period), status: { $ne: 'DELETED' } } },
            { $group: { _id: null, n: { $sum: 1 }, avg: { $avg: '$rating' } } },
          ])
          .next(),
        this.col(COLLECTIONS.reviews).countDocuments({ ...venueIn, ...this.moderationFilter() }),
      ]),
      this.col(COLLECTIONS.lineups)
        .aggregate<{ total: number; filled: number; requests: number; accepted: number }>([
          { $match: { ...(q.cityId ? { cityId: oid(q.cityId) } : {}), createdAt: range(period) } },
          {
            $addFields: {
              accepted: {
                $filter: {
                  input: { $ifNull: ['$requests', []] },
                  cond: { $eq: ['$$this.status', 'ACCEPTED'] },
                },
              },
            },
          },
          {
            $addFields: {
              acceptedRequests: { $size: '$accepted' },
              acceptedPeople: { $sum: '$accepted.size' },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              // To'lgan: qabul qilinganlar (kishi soni) kerakli songa yetgan — keyin yopilgan bo'lsa ham
              filled: { $sum: { $cond: [{ $gte: ['$acceptedPeople', '$needed'] }, 1, 0] } },
              requests: { $sum: { $size: { $ifNull: ['$requests', []] } } },
              accepted: { $sum: '$acceptedRequests' },
            },
          },
        ])
        .next(),
      Promise.all([
        this.col(COLLECTIONS.standing).countDocuments({ ...venueIn, status: 'ACTIVE' }),
        this.col(COLLECTIONS.standing).countDocuments({ ...venueIn, status: 'PENDING' }),
      ]),
    ]);

    const byStatus = emptyStatuses();
    for (const row of venueStatuses) if (row._id in byStatus) byStatus[row._id] = row.n;
    const [total, fresh, freshPrev, withPhone, owners, staff, blocked, botBlocked] = userCounts;
    const [reviewStats, moderationQueue] = reviews;
    return {
      period: this.periodDto(period),
      previous: this.periodDto(prev),
      users: {
        total,
        new: fresh,
        newPrevious: freshPrev,
        withPhone,
        owners,
        staff,
        blocked,
        botBlocked,
      },
      venues: { byStatus, new: newVenues, premium },
      requests: toFunnel(funnel),
      requestsPrevious: toFunnel(funnelPrev),
      games: toGames(games),
      gamesPrevious: toGames(gamesPrev),
      pendingNow: {
        total: pending?.total ?? 0,
        expiringSoon: pending?.soon ?? 0,
        oldestCreatedAt: iso(pending?.oldest),
      },
      reviews: {
        new: reviewStats?.n ?? 0,
        averageRating: reviewStats?.avg == null ? null : Math.round(reviewStats.avg * 100) / 100,
        moderationQueue,
      },
      lineups: {
        total: lineups?.total ?? 0,
        filled: lineups?.filled ?? 0,
        requests: lineups?.requests ?? 0,
        accepted: lineups?.accepted ?? 0,
      },
      standing: { active: standing[0], pending: standing[1] },
    };
  }

  async timeseries(q: AdminVenueStatsQuery): Promise<AdminTimeseriesDto> {
    const period = resolvePeriod(q, this.clock.now(), await this.timeZoneOf(q.cityId));
    const scope = await this.bookingScope(q);
    const tz = period.timeZone;
    const day = (field: string) => ({
      $dateToString: { format: '%Y-%m-%d', date: field, timezone: tz },
    });
    const userScope: Filter = q.cityId ? { cityId: q.cityId } : {};
    const [requests, games, newUsers, withPhone] = await Promise.all([
      this.funnelBy(day('$createdAt'), period, scope),
      this.gamesBy(day('$start'), period, scope),
      this.countByDay(
        COLLECTIONS.users,
        'createdAt',
        { ...userScope, createdAt: range(period) },
        tz,
      ),
      this.countByDay(
        COLLECTIONS.users,
        'phoneVerifiedAt',
        { ...userScope, phoneVerifiedAt: range(period) },
        tz,
      ),
    ]);
    return {
      period: this.periodDto(period),
      points: daysOf(period).map((date) => {
        const r = { ...EMPTY_FUNNEL, ...requests.get(date) };
        const g = { ...EMPTY_GAMES, ...games.get(date) };
        return {
          date,
          requests: r.requests,
          confirmed: r.confirmed,
          rejectedByOwner: r.rejectedByOwner,
          slotTaken: r.slotTaken,
          expired: r.expired,
          withdrawn: r.withdrawn,
          pending: r.pending,
          games: g.total,
          revenue: g.revenue,
          newUsers: newUsers.get(date) ?? 0,
          newUsersWithPhone: withPhone.get(date) ?? 0,
        };
      }),
    };
  }

  async heatmap(q: AdminVenueStatsQuery): Promise<AdminHeatmapDto> {
    const period = resolvePeriod(q, this.clock.now(), await this.timeZoneOf(q.cityId));
    const scope = await this.bookingScope(q);
    const tz = period.timeZone;
    const rows = await this.col(COLLECTIONS.bookings)
      .aggregate<{ _id: { weekday: number; hour: number }; games: number }>([
        { $match: { ...scope, status: { $in: [...GAME_STATUSES] }, start: range(period) } },
        {
          $group: {
            _id: {
              weekday: { $isoDayOfWeek: { date: '$start', timezone: tz } },
              hour: { $hour: { date: '$start', timezone: tz } },
            },
            games: { $sum: 1 },
          },
        },
      ])
      .toArray();
    return {
      period: this.periodDto(period),
      cells: rows
        .map((r) => ({ weekday: r._id.weekday, hour: r._id.hour, games: r.games }))
        .sort((a, b) => a.weekday - b.weekday || a.hour - b.hour),
    };
  }

  async attention(): Promise<AdminAttentionDto> {
    const now = this.clock.now();
    const period = resolvePeriod({}, now, DEFAULT_TIME_ZONE);
    const [pendingVenues, pendingRequests, owners, moderationQueue, expiring] = await Promise.all([
      this.col(COLLECTIONS.venues)
        .find<VenueDoc>({ status: 'PENDING_REVIEW' })
        .sort({ createdAt: 1 })
        .limit(20)
        .toArray(),
      this.bookings({
        status: ['PENDING'],
        allTime: true,
        sort: 'expiresAt',
        order: 'asc',
        limit: 20,
        offset: 0,
        dateField: 'createdAt',
      }),
      this.ownerRows(period, undefined),
      this.col(COLLECTIONS.reviews).countDocuments(this.moderationFilter()),
      this.subscriptions({ state: 'expiring', limit: 20, offset: 0, order: 'asc' }),
    ]);
    const people = await this.people(pendingVenues.map((v) => v.ownerId));
    return {
      pendingVenues: pendingVenues.map((v) => ({
        venue: { id: v._id.toHexString(), name: v.name, slug: v.slug },
        owner: people.get(key(v.ownerId)) ?? null,
        createdAt: v.createdAt.toISOString(),
      })),
      pendingRequests: pendingRequests.items,
      slowOwners: owners
        .filter((o) => o.requests.requests >= 3 && (o.requests.ignoreRate ?? 0) >= 30)
        .sort((a, b) => (b.requests.ignoreRate ?? 0) - (a.requests.ignoreRate ?? 0))
        .slice(0, 10),
      moderationQueue,
      expiringPremium: expiring.items.map((s) => ({
        venue: s.venue,
        owner: s.owner,
        endsAt: s.endsAt,
      })),
    };
  }

  // ============================================================== stadionlar

  async venues(q: AdminVenuesQuery): Promise<AdminVenuesPageDto> {
    const period = resolvePeriod(q, this.clock.now(), await this.timeZoneOf(q.cityId));
    const filter: Filter = {};
    if (q.status) filter.status = q.status;
    if (q.cityId) filter.cityId = oid(q.cityId);
    if (q.ownerId) filter.ownerId = oid(q.ownerId);
    if (q.q) {
      const re = new RegExp(escapeRegex(q.q), 'i');
      filter.$or = [{ name: re }, { slug: re }, { landmarkText: re }];
    }
    const docs = await this.col(COLLECTIONS.venues).find<VenueDoc>(filter).toArray();
    let rows = await this.venueRows(docs, period);
    if (q.plan) rows = rows.filter((r) => r.plan === q.plan);
    const value: Record<AdminVenuesQuery['sort'], (r: AdminVenueRowDto) => number | string | null> =
      {
        name: (r) => r.name,
        createdAt: (r) => r.createdAt,
        requests: (r) => r.requests.requests,
        confirmed: (r) => r.requests.confirmed,
        expired: (r) => r.requests.expired,
        ignoreRate: (r) => r.requests.ignoreRate,
        responseMinutes: (r) => r.requests.responseMinutes.median,
        pending: (r) => r.pendingNow,
        revenue: (r) => r.games.revenue,
        completeness: (r) => r.completeness,
        rating: (r) => (r.rating.count ? r.rating.average : null),
      };
    return page(sortRows(rows, value[q.sort], q.order), q);
  }

  async venue(id: string, q: AdminPeriodQuery): Promise<AdminVenueDetailDto | null> {
    if (!isId(id)) return null;
    const doc = await this.col(COLLECTIONS.venues).findOne<VenueDoc>({ _id: oid(id) });
    if (!doc) return null;
    const city = await this.col(COLLECTIONS.cities).findOne<CityDoc>({ _id: doc.cityId });
    const period = resolvePeriod(q, this.clock.now(), city?.timezone ?? DEFAULT_TIME_ZONE);
    const now = this.clock.now();
    const [[row], pitches, subscription, standingActive, futureActive] = await Promise.all([
      this.venueRows([doc], period),
      this.col(COLLECTIONS.pitches)
        .find<{
          _id: Id;
          name: string;
          format: string | null;
          surface: string | null;
          indoor: boolean | null;
          lighting: boolean | null;
          size: string | null;
          status: string;
        }>({ venueId: doc._id })
        .sort({ createdAt: 1 })
        .toArray(),
      this.col(COLLECTIONS.subscriptions).findOne<{ history: SubscriptionPeriodDoc[] }>({
        _id: doc._id,
      }),
      this.col(COLLECTIONS.standing).countDocuments({ venueId: doc._id, status: 'ACTIVE' }),
      this.col(COLLECTIONS.bookings).countDocuments({
        venueId: doc._id,
        status: { $in: ['PENDING', 'CONFIRMED'] },
        start: { $gt: now },
      }),
    ]);
    if (!row) return null;
    const history = subscription?.history ?? [];
    const people = await this.people([
      ...(doc.staffIds ?? []),
      ...history.map((h) => h.activatedBy),
    ]);
    const district = city?.districts.find((d) => doc.districtId && d._id.equals(doc.districtId));
    return {
      ...row,
      period: this.periodDto(period),
      landmarkText: doc.landmarkText,
      description: doc.description,
      phones: doc.phones ?? [],
      amenities: doc.amenities ?? [],
      photos: doc.photos?.length ?? 0,
      location: doc.location
        ? { lng: doc.location.coordinates[0], lat: doc.location.coordinates[1] }
        : null,
      district: district?.name.uz ?? null,
      rejectReason: doc.rejectReason,
      timeZone: period.timeZone,
      staff: (doc.staffIds ?? []).flatMap((s) => people.get(key(s)) ?? []),
      pitchList: pitches.map((p) => ({
        id: p._id.toHexString(),
        name: p.name,
        format: p.format,
        surface: p.surface,
        indoor: p.indoor,
        lighting: p.lighting,
        size: p.size,
        status: p.status,
      })),
      subscriptionHistory: history.map((h) => ({
        plan: h.plan,
        startsAt: new Date(h.startsAt).toISOString(),
        endsAt: new Date(h.endsAt).toISOString(),
        source: h.source,
        activatedBy: h.activatedBy ? (people.get(h.activatedBy) ?? null) : null,
      })),
      standingActive,
      futureActiveBookings: futureActive,
    };
  }

  private async venueRows(docs: VenueDoc[], period: Period): Promise<AdminVenueRowDto[]> {
    if (docs.length === 0) return [];
    const ids = docs.map((d) => d._id);
    const scope = { venueId: { $in: ids } };
    const now = this.clock.now();
    const [funnels, games, pendingNow, subs, pitchCounts, cities, people] = await Promise.all([
      this.funnelBy('$venueId', period, scope),
      this.gamesBy('$venueId', period, scope),
      this.countBy(COLLECTIONS.bookings, '$venueId', { ...scope, status: 'PENDING' }),
      this.col(COLLECTIONS.subscriptions)
        .find<{ _id: Id; history: SubscriptionPeriodDoc[] }>({ _id: { $in: ids } })
        .toArray(),
      this.countBy(COLLECTIONS.pitches, '$venueId', {
        venueId: { $in: ids },
        status: { $ne: 'ARCHIVED' },
      }),
      this.cityNames(),
      this.people(docs.map((d) => d.ownerId)),
    ]);
    const until = new Map(subs.map((s) => [key(s._id), premiumUntil(s.history, now)]));
    return docs.map((d) => {
      const id = key(d._id);
      const f = funnels.get(id);
      const premium = until.get(id) ?? null;
      const city = cities.get(key(d.cityId));
      return {
        id,
        slug: d.slug,
        name: d.name,
        status: d.status,
        city: city ? { id: key(d.cityId), name: city.name } : null,
        owner: people.get(key(d.ownerId)) ?? null,
        plan: premium ? 'PREMIUM' : 'FREE',
        premiumUntil: iso(premium),
        completeness: d.completeness ?? 0,
        rating: { average: Math.round((d.ratingAvg ?? 0) * 100) / 100, count: d.ratingCount ?? 0 },
        pitches: pitchCounts.get(id) ?? 0,
        createdAt: d.createdAt.toISOString(),
        approvedAt: iso(d.approvedAt),
        lastRequestAt: iso(f?.lastRequestAt),
        pendingNow: pendingNow.get(id) ?? 0,
        requests: toFunnel(f),
        games: toGames(games.get(id)),
      };
    });
  }

  // ============================================================== egalar

  async owners(q: AdminOwnersQuery): Promise<AdminOwnersPageDto> {
    const period = resolvePeriod(q, this.clock.now(), await this.timeZoneOf(q.cityId));
    let rows = await this.ownerRows(period, q.cityId);
    if (q.q) {
      const needle = q.q.toLowerCase();
      rows = rows.filter((r) =>
        [r.owner.name, r.owner.username, r.owner.phone, String(r.owner.telegramId ?? '')].some(
          (v) => v?.toLowerCase().includes(needle),
        ),
      );
    }
    const value: Record<AdminOwnersQuery['sort'], (r: AdminOwnerRowDto) => number | string | null> =
      {
        name: (r) => r.owner.name,
        venues: (r) => r.venues,
        requests: (r) => r.requests.requests,
        expired: (r) => r.requests.expired,
        ignoreRate: (r) => r.requests.ignoreRate,
        responseRate: (r) => r.requests.responseRate,
        responseMinutes: (r) => r.requests.responseMinutes.median,
        pending: (r) => r.pendingNow,
        revenue: (r) => r.games.revenue,
      };
    return page(sortRows(rows, value[q.sort], q.order), q);
  }

  private async ownerRows(period: Period, cityId: string | undefined): Promise<AdminOwnerRowDto[]> {
    const venues = await this.col(COLLECTIONS.venues)
      .find<Pick<VenueDoc, '_id' | 'ownerId' | 'status'>>(cityId ? { cityId: oid(cityId) } : {}, {
        projection: { ownerId: 1, status: 1 },
      })
      .toArray();
    const byOwner = new Map<string, { ids: Id[]; statuses: Record<VenueStatus, number> }>();
    for (const v of venues) {
      const k = key(v.ownerId);
      const entry = byOwner.get(k) ?? { ids: [], statuses: emptyStatuses() };
      entry.ids.push(v._id);
      entry.statuses[v.status] = (entry.statuses[v.status] ?? 0) + 1;
      byOwner.set(k, entry);
    }
    if (byOwner.size === 0) return [];
    const scope: Filter = { venueId: { $in: venues.map((v) => v._id) } };
    const [funnels, games, pendingNow, manual, people] = await Promise.all([
      this.funnelBy('$ownerId', period, scope),
      this.gamesBy('$ownerId', period, scope),
      this.countBy(COLLECTIONS.bookings, '$ownerId', { ...scope, status: 'PENDING' }),
      this.countBy(COLLECTIONS.bookings, '$ownerId', {
        ...scope,
        source: 'MANUAL',
        seriesId: null,
        createdAt: range(period),
      }),
      this.people([...byOwner.keys()]),
    ]);
    return [...byOwner.entries()].flatMap(([ownerId, entry]) => {
      const owner = people.get(ownerId);
      if (!owner) return [];
      const f = funnels.get(ownerId);
      return [
        {
          owner,
          venues: entry.ids.length,
          venueStatuses: entry.statuses,
          requests: toFunnel(f),
          games: toGames(games.get(ownerId)),
          manualBookings: manual.get(ownerId) ?? 0,
          pendingNow: pendingNow.get(ownerId) ?? 0,
          lastDecisionAt: iso(f?.lastDecisionAt),
          lastRequestAt: iso(f?.lastRequestAt),
        },
      ];
    });
  }

  // ============================================================== bandlovlar

  async bookings(q: AdminBookingsQuery): Promise<AdminBookingsPageDto> {
    const match: Filter = await this.bookingScope(q);
    if (q.playerId) match.playerId = oid(q.playerId);
    if (q.status?.length) match.status = { $in: q.status };
    if (q.origin === 'REQUEST') Object.assign(match, { source: 'BOT', seriesId: null });
    if (q.origin === 'MANUAL') Object.assign(match, { source: 'MANUAL', seriesId: null });
    if (q.origin === 'STANDING') match.seriesId = { $type: 'objectId' };
    if (!q.allTime) {
      const period = resolvePeriod(q, this.clock.now(), await this.timeZoneOf(q.cityId));
      match[q.dateField] = range(period);
    }
    if (q.q) {
      const text = q.q.trim();
      const digits = text.replace(/\D/g, '');
      const or: Filter[] = [{ code: text.toUpperCase() }];
      if (digits.length >= 4) {
        const re = new RegExp(escapeRegex(digits));
        or.push({ 'guest.phone': re });
        const players = await this.col(COLLECTIONS.users)
          .find({ phone: re }, { projection: { _id: 1 } })
          .limit(200)
          .toArray();
        if (players.length) or.push({ playerId: { $in: players.map((p) => p._id) } });
      }
      match.$or = or;
    }
    const sortField = q.sort === 'responseMinutes' ? 'responseMin' : q.sort;
    const dir = q.order === 'asc' ? 1 : -1;
    const [result] = await this.col(COLLECTIONS.bookings)
      .aggregate<{ items: BookingDoc[]; total: { n: number }[] }>([
        { $match: match },
        ...bookingFacts,
        { $sort: { [sortField]: dir, _id: dir } },
        {
          $facet: {
            items: [{ $skip: q.offset }, { $limit: q.limit }],
            total: [{ $count: 'n' }],
          },
        },
      ])
      .toArray();
    return {
      items: await this.bookingRows(result?.items ?? []),
      total: result?.total[0]?.n ?? 0,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async booking(id: string): Promise<AdminBookingDetailDto | null> {
    if (!isId(id)) return null;
    const doc = await this.col(COLLECTIONS.bookings)
      .aggregate<BookingDoc>([{ $match: { _id: oid(id) } }, ...bookingFacts])
      .next();
    if (!doc) return null;
    const [[row], venue, queue, reputation] = await Promise.all([
      this.bookingRows([doc]),
      this.col(COLLECTIONS.venues).findOne<VenueDoc>(
        { _id: doc.venueId },
        { projection: { staffIds: 1, ownerId: 1 } },
      ),
      this.col(COLLECTIONS.bookings)
        .find<BookingDoc>({
          _id: { $ne: doc._id },
          pitchId: doc.pitchId,
          status: { $in: ['PENDING', 'CONFIRMED'] },
          start: { $lt: doc.end },
          end: { $gt: doc.start },
        })
        .sort({ createdAt: 1 })
        .limit(10)
        .toArray(),
      doc.playerId ? this.reputation([doc.playerId]) : Promise.resolve(new Map()),
    ]);
    if (!row) return null;
    const actorIds = (doc.history ?? []).map((h) => h.by);
    const people = await this.people([...actorIds, ...queue.map((b) => b.playerId)]);
    const admins = await this.adminIds(actorIds);
    const staff = new Set((venue?.staffIds ?? []).map(key));
    const roleOf = (by: string | null): AdminBookingDetailDto['history'][number]['actorRole'] => {
      if (!by) return 'SYSTEM';
      if (doc.playerId && by === key(doc.playerId)) return 'PLAYER';
      if (by === key(doc.ownerId) || by === key(venue?.ownerId)) return 'OWNER';
      if (staff.has(by)) return 'STAFF';
      if (admins.has(by)) return 'ADMIN';
      return 'STAFF';
    };
    const rep = doc.playerId ? reputation.get(key(doc.playerId)) : undefined;
    return {
      ...row,
      history: (doc.history ?? []).map((h) => ({
        at: new Date(h.at).toISOString(),
        from: h.from,
        to: h.to,
        by: h.by ? (people.get(h.by) ?? null) : null,
        actorRole: roleOf(h.by),
        note: h.note,
      })),
      queue: queue.map((b) => ({
        id: key(b._id),
        code: b.code,
        status: b.status,
        createdAt: b.createdAt.toISOString(),
        player: b.playerId ? (people.get(key(b.playerId)) ?? null) : null,
      })),
      playerReputation: doc.playerId
        ? {
            completed: rep?.completed ?? 0,
            noShow: rep?.noShow ?? 0,
            lateCancel: rep?.lateCancel ?? 0,
          }
        : null,
    };
  }

  private async bookingRows(docs: BookingDoc[]): Promise<AdminBookingRowDto[]> {
    if (docs.length === 0) return [];
    const [venues, pitches, people, timeZones] = await Promise.all([
      this.col(COLLECTIONS.venues)
        .find<Pick<VenueDoc, '_id' | 'name' | 'slug' | 'cityId'>>(
          { _id: { $in: docs.map((d) => d.venueId) } },
          { projection: { name: 1, slug: 1, cityId: 1 } },
        )
        .toArray(),
      this.col(COLLECTIONS.pitches)
        .find<{ _id: Id; name: string }>(
          { _id: { $in: docs.map((d) => d.pitchId) } },
          { projection: { name: 1 } },
        )
        .toArray(),
      this.people(docs.flatMap((d) => [d.ownerId, d.playerId, d.decision?.by])),
      this.cityTimeZones(),
    ]);
    const venueById = new Map(venues.map((v) => [key(v._id), v]));
    const pitchById = new Map(pitches.map((p) => [key(p._id), p]));
    return docs.map((d) => {
      const venue = venueById.get(key(d.venueId));
      return {
        id: key(d._id),
        code: d.code,
        status: d.status,
        origin: d.origin,
        rejectReason: d.rejectReason ?? null,
        venue: { id: key(d.venueId), name: venue?.name ?? '—', slug: venue?.slug ?? '' },
        pitch: { id: key(d.pitchId), name: pitchById.get(key(d.pitchId))?.name ?? '—' },
        owner: people.get(key(d.ownerId)) ?? null,
        player: d.playerId ? (people.get(key(d.playerId)) ?? null) : null,
        guest: d.guest ? { name: d.guest.name, phone: d.guest.phone ?? null } : null,
        start: d.start.toISOString(),
        end: d.end.toISOString(),
        businessDate: d.businessDate,
        price: d.price,
        createdAt: d.createdAt.toISOString(),
        expiresAt: iso(d.expiresAt),
        decidedAt: d.decision ? new Date(d.decision.at).toISOString() : null,
        decidedBy: d.decision ? (people.get(d.decision.by) ?? null) : null,
        responseMinutes:
          d.responseMin === null || d.responseMin === undefined
            ? null
            : Math.round(d.responseMin * 10) / 10,
        lateCancel: d.lateCancel ?? false,
        seriesId: d.seriesId ? key(d.seriesId) : null,
        note: d.note ?? null,
        timeZone: (venue && timeZones.get(key(venue.cityId))) ?? DEFAULT_TIME_ZONE,
      };
    });
  }

  // ============================================================== foydalanuvchilar

  async users(q: AdminUsersQuery): Promise<AdminUsersPageDto> {
    const filter: Filter = {};
    if (q.role) filter.roles = q.role;
    if (q.status) filter.status = q.status;
    if (q.botBlocked !== undefined) filter.botBlocked = q.botBlocked;
    if (q.hasPhone !== undefined)
      filter.phone = q.hasPhone ? { $type: 'string' } : { $not: { $type: 'string' } };
    if (q.cityId) filter.cityId = q.cityId;
    if (q.q) {
      const text = q.q.replace(/^@/, '');
      const re = new RegExp(escapeRegex(text), 'i');
      const or: Filter[] = [
        { firstName: re },
        { lastName: re },
        { username: re },
        { customName: re },
      ];
      const digits = text.replace(/\D/g, '');
      if (digits.length >= 4) or.push({ phone: new RegExp(escapeRegex(digits)) });
      if (/^\d{1,16}$/.test(text)) or.push({ telegramId: Number(text) });
      filter.$or = or;
    }
    const dir = q.order === 'asc' ? 1 : -1;
    const sort: Record<string, 1 | -1> =
      q.sort === 'name' ? { firstName: dir, _id: dir } : { [q.sort]: dir, _id: dir };
    const users = this.col(COLLECTIONS.users);
    const [docs, total] = await Promise.all([
      users.find<UserDoc>(filter).sort(sort).skip(q.offset).limit(q.limit).toArray(),
      users.countDocuments(filter),
    ]);
    const reputation = await this.reputation(docs.map((d) => d._id));
    return {
      items: docs.map((d) => this.userRow(d, reputation)),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async user(id: string): Promise<AdminUserDetailDto | null> {
    if (!isId(id)) return null;
    const userId = oid(id);
    const doc = await this.col(COLLECTIONS.users).findOne<UserDoc>({ _id: userId });
    if (!doc) return null;
    const now = this.clock.now();
    const requestScope = { source: 'BOT', seriesId: null };
    const [reputation, asPlayer, owned, staffOf, standingActive, lineups, reviews, future] =
      await Promise.all([
        this.reputation([userId]),
        this.funnelAllTime({ ...requestScope, playerId: userId }),
        this.col(COLLECTIONS.venues)
          .find<VenueDoc>({ ownerId: userId })
          .sort({ createdAt: 1 })
          .toArray(),
        this.col(COLLECTIONS.venues)
          .find<VenueDoc>({ staffIds: userId })
          .sort({ createdAt: 1 })
          .toArray(),
        this.col(COLLECTIONS.standing).countDocuments({ playerId: userId, status: 'ACTIVE' }),
        this.col(COLLECTIONS.lineups).countDocuments({ authorId: userId }),
        this.col(COLLECTIONS.reviews).countDocuments({
          authorId: userId,
          status: { $ne: 'DELETED' },
        }),
        this.col(COLLECTIONS.bookings).countDocuments({
          playerId: userId,
          status: { $in: ['PENDING', 'CONFIRMED'] },
          start: { $gt: now },
        }),
      ]);
    const ref = (v: VenueDoc) => ({ id: key(v._id), name: v.name, slug: v.slug, status: v.status });
    const asOwner = owned.length
      ? await this.funnelAllTime({ ...requestScope, venueId: { $in: owned.map((v) => v._id) } })
      : null;
    return {
      ...this.userRow(doc, reputation),
      firstName: doc.firstName,
      lastName: doc.lastName,
      customName: doc.customName,
      phoneVerifiedAt: iso(doc.phoneVerifiedAt),
      asPlayer,
      ownedVenues: owned.map(ref),
      staffVenues: staffOf.map(ref),
      asOwner,
      standingActive,
      lineupsAuthored: lineups,
      reviewsWritten: reviews,
      futureActiveBookings: future,
    };
  }

  private userRow(d: UserDoc, reputation: Map<string, ReputationRow>): AdminUserRowDto {
    const r = reputation.get(key(d._id));
    const roles = d.roles.filter((role): role is AdminUserRowDto['roles'][number] =>
      ['PLAYER', 'OWNER', 'STAFF', 'MODERATOR', 'ADMIN'].includes(role),
    );
    return {
      ...toPerson(d),
      roles,
      status: d.status === 'BLOCKED' ? 'BLOCKED' : 'ACTIVE',
      language: d.language,
      cityId: d.cityId,
      botBlocked: d.botBlocked ?? false,
      botBlockedAt: iso(d.botBlockedAt),
      marketingOptOut: d.marketingOptOut ?? false,
      createdAt: d.createdAt.toISOString(),
      bookings: r?.total ?? 0,
      reputation: {
        completed: r?.completed ?? 0,
        noShow: r?.noShow ?? 0,
        lateCancel: r?.lateCancel ?? 0,
        // Backend TZ 4.8: 90 kunda 3 ta NO_SHOW — "⚠️ ishonchsiz"
        unreliable: (r?.noShow90 ?? 0) >= 3,
      },
    };
  }

  // ============================================================== doimiy bron, e'lonlar, sharhlar

  async standing(q: AdminStandingQuery): Promise<AdminStandingPageDto> {
    const filter: Filter = {};
    if (q.status) filter.status = q.status;
    if (q.venueId) filter.venueId = oid(q.venueId);
    if (q.playerId) filter.playerId = oid(q.playerId);
    const dir = q.order === 'asc' ? 1 : -1;
    const col = this.col(COLLECTIONS.standing);
    const [docs, total] = await Promise.all([
      col
        .find<{
          _id: Id;
          code: string;
          status: AdminStandingPageDto['items'][number]['status'];
          terminateReason: string | null;
          source: 'PLAYER' | 'OWNER';
          venueId: Id;
          pitchId: Id;
          playerId: Id | null;
          guest: { name: string; phone: string | null } | null;
          weekday: number;
          hour: number;
          hours: number;
          startsOn: string;
          endsOn: string | null;
          createdAt: Date;
        }>(filter)
        .sort({ createdAt: dir, _id: dir })
        .skip(q.offset)
        .limit(q.limit)
        .toArray(),
      col.countDocuments(filter),
    ]);
    const [venues, pitches, people] = await Promise.all([
      this.venueRefs(docs.map((d) => d.venueId)),
      this.pitchRefs(docs.map((d) => d.pitchId)),
      this.people(docs.map((d) => d.playerId)),
    ]);
    return {
      items: docs.map((d) => ({
        id: key(d._id),
        code: d.code,
        status: d.status,
        terminateReason: d.terminateReason ?? null,
        source: d.source,
        venue: venues.get(key(d.venueId)) ?? { id: key(d.venueId), name: '—', slug: '' },
        pitch: pitches.get(key(d.pitchId)) ?? { id: key(d.pitchId), name: '—' },
        player: d.playerId ? (people.get(key(d.playerId)) ?? null) : null,
        guest: d.guest ? { name: d.guest.name, phone: d.guest.phone ?? null } : null,
        weekday: d.weekday,
        hour: d.hour,
        hours: d.hours,
        startsOn: d.startsOn,
        endsOn: d.endsOn ?? null,
        createdAt: d.createdAt.toISOString(),
      })),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async lineups(q: AdminLineupsQuery): Promise<AdminLineupsPageDto> {
    const period = resolvePeriod(q, this.clock.now(), await this.timeZoneOf(q.cityId));
    const filter: Filter = { createdAt: range(period) };
    if (q.status) filter.status = q.status;
    if (q.cityId) filter.cityId = oid(q.cityId);
    if (q.venueId) filter.venueId = oid(q.venueId);
    if (q.authorId) filter.authorId = oid(q.authorId);
    const dir = q.order === 'asc' ? 1 : -1;
    const col = this.col(COLLECTIONS.lineups);
    const [docs, total] = await Promise.all([
      col
        .find<{
          _id: Id;
          code: string;
          status: AdminLineupsPageDto['items'][number]['status'];
          authorId: Id;
          venueId: Id;
          pitchId: Id;
          startAt: Date;
          endAt: Date;
          needed: number;
          level: string | null;
          costPerPerson: number | null;
          note: string | null;
          requests: { status: string; size: number }[];
          createdAt: Date;
        }>(filter)
        .sort({ createdAt: dir, _id: dir })
        .skip(q.offset)
        .limit(q.limit)
        .toArray(),
      col.countDocuments(filter),
    ]);
    const [venues, pitches, people] = await Promise.all([
      this.venueRefs(docs.map((d) => d.venueId)),
      this.pitchRefs(docs.map((d) => d.pitchId)),
      this.people(docs.map((d) => d.authorId)),
    ]);
    return {
      items: docs.map((d) => {
        const requests: Record<string, number> = {};
        for (const r of d.requests ?? []) requests[r.status] = (requests[r.status] ?? 0) + 1;
        return {
          id: key(d._id),
          code: d.code,
          status: d.status,
          author: people.get(key(d.authorId)) ?? null,
          venue: venues.get(key(d.venueId)) ?? { id: key(d.venueId), name: '—', slug: '' },
          pitch: pitches.get(key(d.pitchId)) ?? { id: key(d.pitchId), name: '—' },
          startAt: d.startAt.toISOString(),
          endAt: d.endAt.toISOString(),
          needed: d.needed,
          accepted: (d.requests ?? [])
            .filter((r) => r.status === 'ACCEPTED')
            .reduce((s, r) => s + (r.size ?? 1), 0),
          requests,
          level: d.level ?? null,
          costPerPerson: d.costPerPerson ?? null,
          note: d.note ?? null,
          createdAt: d.createdAt.toISOString(),
        };
      }),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async reviews(q: AdminReviewsQuery): Promise<AdminReviewsPageDto> {
    const filter: Filter = q.queue ? this.moderationFilter() : {};
    if (q.status && !q.queue) filter.status = q.status;
    if (q.venueId) filter.venueId = oid(q.venueId);
    if (q.authorId) filter.authorId = oid(q.authorId);
    const dir = q.order === 'asc' ? 1 : -1;
    const col = this.col(COLLECTIONS.reviews);
    const [docs, total] = await Promise.all([
      col
        .find<{
          _id: Id;
          rating: number;
          text: string | null;
          status: AdminReviewsPageDto['items'][number]['status'];
          hiddenReason: string | null;
          reporters: string[];
          authorId: Id;
          venueId: Id;
          ownerReply: { text: string; at: Date | null } | null;
          createdAt: Date;
        }>(filter)
        .sort({ createdAt: dir, _id: dir })
        .skip(q.offset)
        .limit(q.limit)
        .toArray(),
      col.countDocuments(filter),
    ]);
    const [venues, people] = await Promise.all([
      this.venueRefs(docs.map((d) => d.venueId)),
      this.people(docs.map((d) => d.authorId)),
    ]);
    return {
      items: docs.map((d) => ({
        id: key(d._id),
        rating: d.rating,
        text: d.text,
        status: d.status,
        hiddenReason: d.hiddenReason ?? null,
        reports: d.reporters?.length ?? 0,
        author: people.get(key(d.authorId)) ?? null,
        venue: venues.get(key(d.venueId)) ?? { id: key(d.venueId), name: '—', slug: '' },
        ownerReply: d.ownerReply ? { text: d.ownerReply.text, at: iso(d.ownerReply.at) } : null,
        createdAt: d.createdAt.toISOString(),
      })),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  // ============================================================== marketing, obunalar, shaharlar

  async campaigns(): Promise<AdminCampaignsDto> {
    const [campaigns, broadcasts, cities] = await Promise.all([
      this.col(COLLECTIONS.campaigns)
        .find<{
          _id: Id;
          kind: string;
          cityId: string;
          venueIds: string[];
          status: string;
          stats: Record<string, number>;
          createdAt: Date;
          finishedAt: Date | null;
        }>({})
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray(),
      this.col(COLLECTIONS.broadcasts)
        .find<{
          _id: Id;
          audience: string;
          text: string;
          photo: string | null;
          createdBy: number;
          recipients: number;
          stats: Record<string, number>;
          createdAt: Date;
        }>({})
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray(),
      this.cityNames(),
    ]);
    const venues = await this.venueRefs(
      campaigns.flatMap((c) => (c.venueIds ?? []).filter(isId).map(oid)),
    );
    const authors = await this.col(COLLECTIONS.users)
      .find<UserDoc>({ telegramId: { $in: [...new Set(broadcasts.map((b) => b.createdBy))] } })
      .toArray();
    const authorByTg = new Map(authors.map((u) => [u.telegramId, toPerson(u)]));
    return {
      campaigns: campaigns.map((c) => {
        const stats = c.stats ?? {};
        const reached = (stats.delivered ?? 0) + (stats.blocked ?? 0);
        return {
          id: key(c._id),
          kind: c.kind,
          city: cities.get(c.cityId)?.name ?? null,
          venues: (c.venueIds ?? []).flatMap((v) => venues.get(v) ?? []),
          status: c.status,
          stats,
          // MK-7: yetib borganlar ichida bloklaganlar
          blockRate: reached > 0 ? Math.round(((stats.blocked ?? 0) / reached) * 1000) / 10 : null,
          createdAt: c.createdAt.toISOString(),
          finishedAt: iso(c.finishedAt),
        };
      }),
      broadcasts: broadcasts.map((b) => ({
        id: key(b._id),
        audience: b.audience,
        text: b.text,
        hasPhoto: Boolean(b.photo),
        createdBy: authorByTg.get(b.createdBy) ?? null,
        recipients: b.recipients,
        stats: b.stats ?? {},
        createdAt: b.createdAt.toISOString(),
      })),
    };
  }

  async subscriptions(q: AdminSubscriptionsQuery): Promise<AdminSubscriptionsPageDto> {
    const now = this.clock.now();
    const soon = new Date(now.getTime() + 7 * DAY_MS);
    const state: Filter =
      q.state === 'active'
        ? { endsAt: { $gt: now } }
        : q.state === 'expiring'
          ? { endsAt: { $gt: now, $lte: soon } }
          : q.state === 'expired'
            ? { endsAt: { $lte: now } }
            : {};
    const dir = q.order === 'asc' ? 1 : -1;
    const [result] = await this.col(COLLECTIONS.subscriptions)
      .aggregate<{
        items: {
          _id: Id;
          startsAt: Date;
          endsAt: Date;
          source: string;
          activatedBy: string | null;
        }[];
        total: { n: number }[];
      }>([
        { $unwind: '$history' },
        { $match: { 'history.plan': 'PREMIUM' } },
        { $sort: { 'history.endsAt': -1 } },
        {
          $group: {
            _id: '$_id',
            startsAt: { $min: '$history.startsAt' },
            endsAt: { $max: '$history.endsAt' },
            source: { $first: '$history.source' },
            activatedBy: { $first: '$history.activatedBy' },
          },
        },
        { $match: state },
        { $sort: { endsAt: dir, _id: dir } },
        { $facet: { items: [{ $skip: q.offset }, { $limit: q.limit }], total: [{ $count: 'n' }] } },
      ])
      .toArray();
    const items = result?.items ?? [];
    const venues = await this.col(COLLECTIONS.venues)
      .find<VenueDoc>({ _id: { $in: items.map((i) => i._id) } })
      .toArray();
    const venueById = new Map(venues.map((v) => [key(v._id), v]));
    const people = await this.people([
      ...venues.map((v) => v.ownerId),
      ...items.map((i) => i.activatedBy),
    ]);
    return {
      items: items.map((i) => {
        const v = venueById.get(key(i._id));
        return {
          venue: {
            id: key(i._id),
            name: v?.name ?? '—',
            slug: v?.slug ?? '',
            status: v?.status ?? 'ARCHIVED',
          },
          owner: v ? (people.get(key(v.ownerId)) ?? null) : null,
          plan: 'PREMIUM',
          source: i.source,
          startsAt: new Date(i.startsAt).toISOString(),
          endsAt: new Date(i.endsAt).toISOString(),
          daysLeft: Math.max(0, Math.ceil((new Date(i.endsAt).getTime() - now.getTime()) / DAY_MS)),
          activatedBy: i.activatedBy ? (people.get(i.activatedBy) ?? null) : null,
        };
      }),
      total: result?.total[0]?.n ?? 0,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async cities(): Promise<AdminCitiesDto> {
    const [cities, venues, users, landmarks] = await Promise.all([
      this.col(COLLECTIONS.cities).find<CityDoc>({}).sort({ order: 1, _id: 1 }).toArray(),
      this.col(COLLECTIONS.venues)
        .aggregate<{ _id: { city: Id; status: VenueStatus }; n: number }>([
          { $group: { _id: { city: '$cityId', status: '$status' }, n: { $sum: 1 } } },
        ])
        .toArray(),
      this.countBy(COLLECTIONS.users, '$cityId', {}),
      this.countBy(COLLECTIONS.landmarks, '$cityId', {}),
    ]);
    return cities.map((c) => {
      const id = key(c._id);
      const statuses = emptyStatuses();
      for (const v of venues) if (key(v._id.city) === id) statuses[v._id.status] = v.n;
      return {
        id,
        slug: c.slug,
        name: c.name,
        timeZone: c.timezone,
        isActive: c.isActive,
        districts: (c.districts ?? []).map((d) => ({
          id: key(d._id),
          name: d.name,
          isActive: d.isActive,
        })),
        venues: statuses,
        users: users.get(id) ?? 0,
        landmarks: landmarks.get(id) ?? 0,
      };
    });
  }

  // ============================================================== ichki yordamchilar

  /** So'rovlar voronkasi (davrda yaratilgan o'yinchi so'rovlari), `groupKey` bo'yicha */
  private async funnelBy(
    groupKey: unknown,
    period: Period,
    scope: Filter,
  ): Promise<Map<string, FunnelRow>> {
    const rows = await this.col(COLLECTIONS.bookings)
      .aggregate<FunnelRow & { responseP90s?: (number | null)[] }>([
        { $match: { ...scope, source: 'BOT', seriesId: null, createdAt: range(period) } },
        ...bookingFacts,
        funnelGroup(groupKey),
      ])
      .toArray();
    return new Map(rows.map((r) => [key(r._id), unwrapPercentile(r)]));
  }

  private async funnelAllTime(match: Filter) {
    const row = await this.col(COLLECTIONS.bookings)
      .aggregate<FunnelRow & { responseP90s?: (number | null)[] }>([
        { $match: match },
        ...bookingFacts,
        funnelGroup(null),
      ])
      .next();
    return toFunnel(row ? unwrapPercentile(row) : undefined);
  }

  /** O'yinlar (boshlanishi davrga tushgan), `groupKey` bo'yicha */
  private async gamesBy(
    groupKey: unknown,
    period: Period,
    scope: Filter,
  ): Promise<Map<string, GamesRow>> {
    const rows = await this.col(COLLECTIONS.bookings)
      .aggregate<GamesRow>([
        { $match: { ...scope, status: { $in: [...GAME_STATUSES] }, start: range(period) } },
        ...bookingFacts.slice(0, 1),
        gamesGroup(groupKey),
      ])
      .toArray();
    return new Map(rows.map((r) => [key(r._id), r]));
  }

  private async countBy(
    collection: (typeof COLLECTIONS)[keyof typeof COLLECTIONS],
    groupKey: unknown,
    match: Filter,
  ): Promise<Map<string, number>> {
    const rows = await this.col(collection)
      .aggregate<{ _id: unknown; n: number }>([
        { $match: match },
        { $group: { _id: groupKey, n: { $sum: 1 } } },
      ])
      .toArray();
    return new Map(rows.map((r) => [key(r._id), r.n]));
  }

  private async countByDay(
    collection: (typeof COLLECTIONS)[keyof typeof COLLECTIONS],
    field: string,
    match: Filter,
    timeZone: string,
  ): Promise<Map<string, number>> {
    const day = { $dateToString: { format: '%Y-%m-%d', date: `$${field}`, timezone: timeZone } };
    return this.countBy(collection, day, match);
  }

  /** Bandlovlarni shahar / stadion / egasi bo'yicha cheklash */
  private async bookingScope(q: {
    cityId?: string | undefined;
    venueId?: string | undefined;
    ownerId?: string | undefined;
  }): Promise<Filter> {
    const scope: Filter = {};
    if (q.venueId) scope.venueId = oid(q.venueId);
    else if (q.cityId) scope.venueId = { $in: await this.venueIdsOfCity(q.cityId) };
    if (q.ownerId) scope.ownerId = oid(q.ownerId);
    return scope;
  }

  private async venueIdsOfCity(cityId: string): Promise<Id[]> {
    const docs = await this.col(COLLECTIONS.venues)
      .find({ cityId: oid(cityId) }, { projection: { _id: 1 } })
      .toArray();
    return docs.map((d) => d._id as Id);
  }

  private async premiumVenueIds(now: Date): Promise<Id[]> {
    const docs = await this.col(COLLECTIONS.subscriptions)
      .find(
        {
          history: {
            $elemMatch: { plan: 'PREMIUM', startsAt: { $lte: now }, endsAt: { $gt: now } },
          },
        },
        { projection: { _id: 1 } },
      )
      .toArray();
    return docs.map((d) => d._id as Id);
  }

  private moderationFilter(): Filter {
    return { status: 'HIDDEN', hiddenReason: { $in: ['REPORTS', 'AUTO_FILTER'] } };
  }

  private async timeZoneOf(cityId: string | undefined): Promise<string> {
    if (!cityId) return DEFAULT_TIME_ZONE;
    const city = await this.col(COLLECTIONS.cities).findOne<CityDoc>(
      { _id: oid(cityId) },
      { projection: { timezone: 1 } },
    );
    return city?.timezone ?? DEFAULT_TIME_ZONE;
  }

  private async cityNames(): Promise<Map<string, { name: string; timeZone: string }>> {
    const docs = await this.col(COLLECTIONS.cities)
      .find<CityDoc>({}, { projection: { name: 1, timezone: 1 } })
      .toArray();
    return new Map(docs.map((c) => [key(c._id), { name: c.name.uz, timeZone: c.timezone }]));
  }

  private async cityTimeZones(): Promise<Map<string, string>> {
    const names = await this.cityNames();
    return new Map([...names].map(([id, c]) => [id, c.timeZone]));
  }

  private async people(ids: readonly unknown[]): Promise<Map<string, PersonDto>> {
    const unique = [...new Set(ids.map(key).filter(isId))];
    if (unique.length === 0) return new Map();
    const docs = await this.col(COLLECTIONS.users)
      .find<UserDoc>({ _id: { $in: unique.map(oid) } })
      .toArray();
    return new Map(docs.map((u) => [key(u._id), toPerson(u)]));
  }

  private async adminIds(ids: readonly unknown[]): Promise<Set<string>> {
    const unique = [...new Set(ids.map(key).filter(isId))];
    if (unique.length === 0) return new Set();
    const docs = await this.col(COLLECTIONS.users)
      .find({ _id: { $in: unique.map(oid) }, roles: 'ADMIN' }, { projection: { _id: 1 } })
      .toArray();
    return new Set(docs.map((d) => key(d._id)));
  }

  private async venueRefs(
    ids: readonly Id[],
  ): Promise<Map<string, { id: string; name: string; slug: string }>> {
    if (ids.length === 0) return new Map();
    const docs = await this.col(COLLECTIONS.venues)
      .find<VenueDoc>({ _id: { $in: [...ids] } }, { projection: { name: 1, slug: 1 } })
      .toArray();
    return new Map(docs.map((v) => [key(v._id), { id: key(v._id), name: v.name, slug: v.slug }]));
  }

  private async pitchRefs(ids: readonly Id[]): Promise<Map<string, { id: string; name: string }>> {
    if (ids.length === 0) return new Map();
    const docs = await this.col(COLLECTIONS.pitches)
      .find<{ _id: Id; name: string }>({ _id: { $in: [...ids] } }, { projection: { name: 1 } })
      .toArray();
    return new Map(docs.map((p) => [key(p._id), { id: key(p._id), name: p.name }]));
  }

  /** Backend TZ 4.8: o'yinchi ishonchliligi bandlovlardan hisoblanadi */
  private async reputation(ids: readonly Id[]): Promise<Map<string, ReputationRow>> {
    if (ids.length === 0) return new Map();
    const since = new Date(this.clock.now().getTime() - 90 * DAY_MS);
    const rows = await this.col(COLLECTIONS.bookings)
      .aggregate<ReputationRow & { _id: Id }>([
        { $match: { playerId: { $in: [...ids] } } },
        {
          $group: {
            _id: '$playerId',
            total: { $sum: 1 },
            completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
            noShow: { $sum: { $cond: [{ $eq: ['$status', 'NO_SHOW'] }, 1, 0] } },
            noShow90: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ['$status', 'NO_SHOW'] }, { $gte: ['$start', since] }] },
                  1,
                  0,
                ],
              },
            },
            lateCancel: { $sum: { $cond: [{ $eq: ['$lateCancel', true] }, 1, 0] } },
          },
        },
      ])
      .toArray();
    return new Map(rows.map((r) => [key(r._id), r]));
  }

  private periodDto(p: Period) {
    return { from: p.from, to: p.to, timeZone: p.timeZone };
  }
}

interface ReputationRow {
  total: number;
  completed: number;
  noShow: number;
  noShow90: number;
  lateCancel: number;
}
