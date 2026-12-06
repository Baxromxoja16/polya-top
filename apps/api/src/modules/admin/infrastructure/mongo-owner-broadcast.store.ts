import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Schema, Types } from 'mongoose';
import {
  type BroadcastAudience,
  type BroadcastCounter,
  type BroadcastStats,
  EMPTY_BROADCAST_STATS,
  type OwnerBroadcast,
  OwnerBroadcastStore,
} from '../domain/owner-broadcast.js';

export const OWNER_BROADCAST_MODEL = 'OwnerBroadcast';

interface OwnerBroadcastDocument {
  _id: Types.ObjectId;
  audience: BroadcastAudience;
  text: string;
  photo: string | null;
  createdBy: number;
  recipients: number;
  stats: BroadcastStats;
  createdAt: Date;
}

export const OwnerBroadcastSchema = new Schema<OwnerBroadcastDocument>(
  {
    audience: { type: String, required: true },
    text: { type: String, default: '' },
    photo: { type: String, default: null },
    createdBy: { type: Number, required: true },
    recipients: { type: Number, required: true },
    stats: { type: Schema.Types.Mixed, default: () => ({ ...EMPTY_BROADCAST_STATS }) },
    createdAt: { type: Date, required: true },
  },
  { collection: 'owner_broadcasts', versionKey: false },
);
OwnerBroadcastSchema.index({ createdAt: -1 }, { name: 'recent' });

const toBroadcast = (d: OwnerBroadcastDocument): OwnerBroadcast => ({
  id: d._id.toHexString(),
  audience: d.audience,
  text: d.text,
  photo: d.photo,
  createdBy: d.createdBy,
  recipients: d.recipients,
  stats: { ...EMPTY_BROADCAST_STATS, ...d.stats },
  createdAt: d.createdAt,
});

@Injectable()
export class MongoOwnerBroadcastStore extends OwnerBroadcastStore {
  constructor(
    @InjectModel(OWNER_BROADCAST_MODEL) private readonly model: Model<OwnerBroadcastDocument>,
  ) {
    super();
  }

  async create(input: Omit<OwnerBroadcast, 'id' | 'stats'>): Promise<OwnerBroadcast> {
    const doc = await this.model.create({ ...input, stats: { ...EMPTY_BROADCAST_STATS } });
    return toBroadcast(doc.toObject());
  }

  async increment(id: string, counter: BroadcastCounter, by = 1): Promise<void> {
    if (!Types.ObjectId.isValid(id)) return;
    await this.model.updateOne({ _id: id }, { $inc: { [`stats.${counter}`]: by } }).exec();
  }

  async findById(id: string): Promise<OwnerBroadcast | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const doc = await this.model.findById(id).lean<OwnerBroadcastDocument>().exec();
    return doc ? toBroadcast(doc) : null;
  }

  async recent(limit: number): Promise<OwnerBroadcast[]> {
    const docs = await this.model
      .find()
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .lean<OwnerBroadcastDocument[]>()
      .exec();
    return docs.map(toBroadcast);
  }
}
