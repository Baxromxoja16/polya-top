import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type LocalDate, PhoneNumber } from '@polya/shared-kernel';
import { type Model, type QueryFilter, Types } from 'mongoose';
import { saveVersioned } from '../../../platform/database/versioned-save.js';
import {
  StandingBooking,
  type StandingBookingId,
  type StandingStatus,
} from '../domain/standing-booking.js';
import { StandingBookingStore } from '../domain/standing-booking-store.js';
import { STANDING_MODEL, type StandingDocument } from './standing.schemas.js';

const oid = (id: string) => new Types.ObjectId(id);
const LIVE: StandingStatus[] = ['PENDING', 'ACTIVE'];

@Injectable()
export class MongoStandingStore extends StandingBookingStore implements OnModuleInit {
  constructor(@InjectModel(STANDING_MODEL) private readonly series: Model<StandingDocument>) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.series.createIndexes();
  }

  async findById(id: StandingBookingId): Promise<StandingBooking | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    return toStanding(await this.series.findById(id).lean<StandingDocument>().exec());
  }

  async save(series: StandingBooking): Promise<void> {
    await saveVersioned(this.series, toStandingDoc(series), series.version);
    series.markPersisted();
  }

  async listByPlayer(
    playerId: string,
    statuses: readonly StandingStatus[],
  ): Promise<StandingBooking[]> {
    if (!Types.ObjectId.isValid(playerId)) return [];
    return this.many({ playerId: oid(playerId), status: { $in: [...statuses] } });
  }

  async listByVenues(
    venueIds: readonly string[],
    statuses: readonly StandingStatus[],
  ): Promise<StandingBooking[]> {
    const ids = venueIds.filter((id) => Types.ObjectId.isValid(id)).map(oid);
    return this.many({ venueId: { $in: ids }, status: { $in: [...statuses] } });
  }

  async countLiveByPlayer(playerId: string): Promise<number> {
    if (!Types.ObjectId.isValid(playerId)) return 0;
    return this.series.countDocuments({ playerId: oid(playerId), status: { $in: LIVE } });
  }

  async findLiveDuplicate(
    playerId: string,
    pitchId: string,
    weekday: number,
    hour: number,
  ): Promise<StandingBooking | null> {
    if (!Types.ObjectId.isValid(playerId) || !Types.ObjectId.isValid(pitchId)) return null;
    return toStanding(
      await this.series
        .findOne({
          playerId: oid(playerId),
          pitchId: oid(pitchId),
          weekday,
          hour,
          status: { $in: LIVE },
        })
        .lean<StandingDocument>()
        .exec(),
    );
  }

  async findDueForExpiry(now: Date, limit: number): Promise<StandingBooking[]> {
    return this.many({ status: 'PENDING', expiresAt: { $lte: now } }, limit);
  }

  async findNeedingWindow(until: LocalDate, limit: number): Promise<StandingBooking[]> {
    return this.many(
      {
        status: 'ACTIVE',
        $or: [{ materializedUntil: null }, { materializedUntil: { $lt: until } }],
      },
      limit,
    );
  }

  async findEndingBy(by: LocalDate, limit: number): Promise<StandingBooking[]> {
    return this.many({ status: 'ACTIVE', endsOn: { $ne: null, $lte: by } }, limit);
  }

  private async many(filter: QueryFilter<StandingDocument>, limit = 500) {
    const docs = await this.series
      .find(filter)
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean<StandingDocument[]>()
      .exec();
    return docs.map((d) => toStanding(d) as StandingBooking);
  }
}

export function toStandingDoc(s: StandingBooking): StandingDocument {
  return {
    _id: oid(s.id),
    code: s.code,
    pitchId: oid(s.pitchId),
    venueId: oid(s.venueId),
    ownerId: oid(s.ownerId),
    playerId: s.playerId ? oid(s.playerId) : null,
    guest: s.guest ? { name: s.guest.name, phone: s.guest.phone?.value ?? null } : null,
    source: s.source,
    weekday: s.weekday,
    hour: s.hour,
    hours: s.hours,
    startsOn: s.startsOn,
    endsOn: s.endsOn,
    status: s.status,
    terminateReason: s.terminateReason,
    note: s.note,
    materializedUntil: s.materializedUntil,
    expiresAt: s.expiresAt,
    confirmedBy: s.confirmedBy,
    endingNoticeFor: s.endingNoticeFor,
    history: s.history.map((h) => ({ ...h })),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    version: s.version + 1,
  };
}

function toStanding(d: StandingDocument | null): StandingBooking | null {
  if (!d) return null;
  return StandingBooking.reconstitute(
    d._id.toHexString() as StandingBookingId,
    {
      code: d.code,
      pitchId: d.pitchId.toHexString(),
      venueId: d.venueId.toHexString(),
      ownerId: d.ownerId.toHexString(),
      playerId: d.playerId?.toHexString() ?? null,
      guest: d.guest
        ? { name: d.guest.name, phone: d.guest.phone ? PhoneNumber.parse(d.guest.phone) : null }
        : null,
      source: d.source,
      weekday: d.weekday,
      hour: d.hour,
      hours: d.hours,
      startsOn: d.startsOn,
      endsOn: d.endsOn,
      status: d.status,
      terminateReason: d.terminateReason,
      note: d.note,
      materializedUntil: d.materializedUntil,
      expiresAt: d.expiresAt,
      confirmedBy: d.confirmedBy,
      endingNoticeFor: d.endingNoticeFor,
      history: d.history,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    },
    d.version,
  );
}
