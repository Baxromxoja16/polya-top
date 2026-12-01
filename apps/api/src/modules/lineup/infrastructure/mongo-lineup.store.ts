import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type LocalDate, TimeRange } from '@polya/shared-kernel';
import { type Model, type QueryFilter, Schema, Types } from 'mongoose';
import { isDuplicateKeyError, saveVersioned } from '../../../platform/database/versioned-save.js';
import {
  type CancelReason,
  type JoinRequest,
  Lineup,
  type LineupId,
  type LineupLevel,
  type LineupStatus,
} from '../domain/lineup.js';
import { DuplicateLineupError, type FeedQuery, LineupStore } from '../domain/lineup-store.js';

export const LINEUP_MODEL = 'Lineup';

interface RequestDocument extends Omit<JoinRequest, 'userId'> {
  userId: Types.ObjectId;
}

interface LineupDocument {
  _id: Types.ObjectId;
  code: string;
  bookingId: Types.ObjectId;
  /** Faqat OCHIQ/TO'LDI bo'lganda to'ldiriladi — LU-1 unique indeks shu maydonda */
  activeBookingId: Types.ObjectId | null;
  authorId: Types.ObjectId;
  cityId: Types.ObjectId;
  venueId: Types.ObjectId;
  pitchId: Types.ObjectId;
  startAt: Date;
  endAt: Date;
  businessDate: string;
  needed: number;
  level: LineupLevel | null;
  costPerPerson: number | null;
  note: string | null;
  status: LineupStatus;
  cancelReason: CancelReason | null;
  requests: RequestDocument[];
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

const RequestSchema = new Schema<RequestDocument>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    size: { type: Number, required: true },
    status: { type: String, required: true },
    declineReason: { type: String, default: null },
    createdAt: { type: Date, required: true },
    decidedAt: { type: Date, default: null },
    remindedAt: { type: Date, default: null },
  },
  { _id: false },
);

export const LineupSchema = new Schema<LineupDocument>(
  {
    code: { type: String, required: true },
    bookingId: { type: Schema.Types.ObjectId, required: true },
    activeBookingId: { type: Schema.Types.ObjectId, default: null },
    authorId: { type: Schema.Types.ObjectId, required: true },
    cityId: { type: Schema.Types.ObjectId, required: true },
    venueId: { type: Schema.Types.ObjectId, required: true },
    pitchId: { type: Schema.Types.ObjectId, required: true },
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    businessDate: { type: String, required: true },
    needed: { type: Number, required: true },
    level: { type: String, default: null },
    costPerPerson: { type: Number, default: null },
    note: { type: String, default: null },
    status: { type: String, required: true },
    cancelReason: { type: String, default: null },
    requests: { type: [RequestSchema], default: [] },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
    version: { type: Number, required: true },
  },
  { collection: 'lineups', versionKey: false },
);
LineupSchema.index({ code: 1 }, { unique: true, name: 'uniq_code' });
// LU-1: bitta bandlovga bitta faol e'lon (parallel ochishda ham)
LineupSchema.index(
  { activeBookingId: 1 },
  {
    unique: true,
    name: 'uniq_active_booking',
    partialFilterExpression: { activeBookingId: { $type: 'objectId' } },
  },
);
LineupSchema.index({ cityId: 1, status: 1, startAt: 1 }, { name: 'feed' });
LineupSchema.index({ authorId: 1, status: 1 }, { name: 'author_status' });
LineupSchema.index({ 'requests.userId': 1, 'requests.status': 1 }, { name: 'participant' });
LineupSchema.index({ status: 1, startAt: 1 }, { name: 'sweep' });

const ACTIVE: LineupStatus[] = ['OPEN', 'FULL'];
const oid = (id: string) => new Types.ObjectId(id);

@Injectable()
export class MongoLineupStore extends LineupStore implements OnModuleInit {
  constructor(@InjectModel(LINEUP_MODEL) private readonly model: Model<LineupDocument>) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.model.createIndexes();
  }

  async findById(id: LineupId): Promise<Lineup | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    return toLineup(await this.model.findById(id).lean<LineupDocument>().exec());
  }

  async findByCode(code: string): Promise<Lineup | null> {
    return toLineup(await this.model.findOne({ code }).lean<LineupDocument>().exec());
  }

  async findActiveByBooking(bookingId: string): Promise<Lineup | null> {
    if (!Types.ObjectId.isValid(bookingId)) return null;
    return toLineup(
      await this.model
        .findOne({ activeBookingId: oid(bookingId) })
        .lean<LineupDocument>()
        .exec(),
    );
  }

  async feed(query: FeedQuery): Promise<Lineup[]> {
    const docs = await this.model
      .find(feedFilter(query))
      .sort({ startAt: 1, _id: 1 })
      .skip(query.offset ?? 0)
      .limit(query.limit)
      .lean<LineupDocument[]>()
      .exec();
    return docs.map((d) => toLineup(d) as Lineup);
  }

  countFeed(query: Omit<FeedQuery, 'limit' | 'offset'>): Promise<number> {
    return this.model.countDocuments(feedFilter(query)).exec();
  }

  async listActiveByAuthor(authorId: string): Promise<Lineup[]> {
    return this.list({ authorId: oid(authorId), status: { $in: ACTIVE } });
  }

  async listActiveByParticipant(userId: string): Promise<Lineup[]> {
    return this.list({
      status: { $in: ACTIVE },
      requests: { $elemMatch: { userId: oid(userId), status: { $in: ['PENDING', 'ACCEPTED'] } } },
    });
  }

  async countPendingOf(userId: string): Promise<number> {
    return this.model
      .countDocuments({
        status: 'OPEN',
        requests: { $elemMatch: { userId: oid(userId), status: 'PENDING' } },
      })
      .exec();
  }

  async listDue(now: Date, joinCutoff: Date, limit: number): Promise<Lineup[]> {
    const docs = await this.model
      .find({
        status: { $in: ACTIVE },
        $or: [
          { startAt: { $lte: now } },
          // `joinCutoff = now + 30 daq.`: shu paytgacha boshlanadiganlarning kutayotgan so'rovlari
          { startAt: { $lte: joinCutoff }, 'requests.status': 'PENDING' },
        ],
      })
      .sort({ startAt: 1 })
      .limit(limit)
      .lean<LineupDocument[]>()
      .exec();
    return docs.map((d) => toLineup(d) as Lineup);
  }

  async listActive(limit: number): Promise<Lineup[]> {
    const docs = await this.model
      .find({ status: { $in: ACTIVE } })
      .sort({ startAt: 1 })
      .limit(limit)
      .lean<LineupDocument[]>()
      .exec();
    return docs.map((d) => toLineup(d) as Lineup);
  }

  async listWithStalePending(before: Date, limit: number): Promise<Lineup[]> {
    const docs = await this.model
      .find({
        status: 'OPEN',
        requests: {
          $elemMatch: { status: 'PENDING', createdAt: { $lte: before }, remindedAt: null },
        },
      })
      .limit(limit)
      .lean<LineupDocument[]>()
      .exec();
    return docs.map((d) => toLineup(d) as Lineup);
  }

  async listCreatedSince(since: Date): Promise<Lineup[]> {
    const docs = await this.model
      .find({ createdAt: { $gte: since } })
      .limit(5_000)
      .lean<LineupDocument[]>()
      .exec();
    return docs.map((d) => toLineup(d) as Lineup);
  }

  async save(lineup: Lineup): Promise<void> {
    try {
      await saveVersioned(
        this.model,
        {
          _id: oid(lineup.id),
          code: lineup.code,
          bookingId: oid(lineup.bookingId),
          activeBookingId: lineup.isActive ? oid(lineup.bookingId) : null,
          authorId: oid(lineup.authorId),
          cityId: oid(lineup.cityId),
          venueId: oid(lineup.venueId),
          pitchId: oid(lineup.pitchId),
          startAt: lineup.range.start,
          endAt: lineup.range.end,
          businessDate: lineup.businessDate,
          needed: lineup.needed,
          level: lineup.level,
          costPerPerson: lineup.costPerPerson,
          note: lineup.note,
          status: lineup.status,
          cancelReason: lineup.cancelReason,
          requests: lineup.requests.map((r) => ({ ...r, userId: oid(r.userId) })),
          createdAt: lineup.createdAt,
          updatedAt: lineup.updatedAt,
          version: lineup.version + 1,
        },
        lineup.version,
      );
    } catch (error) {
      if (isDuplicateKeyError(error) && error.keyPattern && 'activeBookingId' in error.keyPattern)
        throw new DuplicateLineupError('Booking already has an active lineup');
      throw error;
    }
    lineup.markPersisted();
  }

  private async list(filter: QueryFilter<LineupDocument>): Promise<Lineup[]> {
    const docs = await this.model
      .find(filter)
      .sort({ startAt: 1 })
      .limit(50)
      .lean<LineupDocument[]>()
      .exec();
    return docs.map((d) => toLineup(d) as Lineup);
  }
}

function feedFilter(q: Omit<FeedQuery, 'limit' | 'offset'>): QueryFilter<LineupDocument> {
  return {
    cityId: oid(q.cityId),
    status: 'OPEN',
    startAt: { $gt: q.startAfter, ...(q.startBefore ? { $lt: q.startBefore } : {}) },
    ...(q.excludeAuthor ? { authorId: { $ne: oid(q.excludeAuthor) } } : {}),
  };
}

function toLineup(d: LineupDocument | null): Lineup | null {
  if (!d) return null;
  return Lineup.reconstitute(
    d._id.toHexString() as LineupId,
    {
      code: d.code,
      bookingId: d.bookingId.toHexString(),
      authorId: d.authorId.toHexString(),
      cityId: d.cityId.toHexString(),
      venueId: d.venueId.toHexString(),
      pitchId: d.pitchId.toHexString(),
      range: TimeRange.of(d.startAt, d.endAt),
      businessDate: d.businessDate as LocalDate,
      needed: d.needed,
      level: d.level,
      costPerPerson: d.costPerPerson,
      note: d.note,
      status: d.status,
      cancelReason: d.cancelReason,
      requests: d.requests.map((r) => ({
        userId: r.userId.toHexString(),
        size: r.size,
        status: r.status,
        declineReason: r.declineReason ?? null,
        createdAt: r.createdAt,
        decidedAt: r.decidedAt ?? null,
        remindedAt: r.remindedAt ?? null,
      })),
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    },
    d.version,
  );
}
