import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Schema, Types } from 'mongoose';
import { LineupAlertStore } from '../domain/lineup-store.js';

export const LINEUP_ALERT_MODEL = 'LineupAlert';

interface AlertDocument {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  cityId: Types.ObjectId | null;
  enabled: boolean;
  /** Kunlik limit hisoblagichi (shahar sanasi, YYYY-MM-DD) */
  day: string | null;
  count: number;
}

export const LineupAlertSchema = new Schema<AlertDocument>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    cityId: { type: Schema.Types.ObjectId, default: null },
    enabled: { type: Boolean, required: true },
    day: { type: String, default: null },
    count: { type: Number, default: 0 },
  },
  { collection: 'lineup_alerts', versionKey: false },
);
LineupAlertSchema.index({ userId: 1 }, { unique: true, name: 'uniq_user' });
LineupAlertSchema.index({ cityId: 1, enabled: 1 }, { name: 'city_enabled' });

const oid = (id: string) => new Types.ObjectId(id);

@Injectable()
export class MongoLineupAlertStore extends LineupAlertStore implements OnModuleInit {
  constructor(@InjectModel(LINEUP_ALERT_MODEL) private readonly model: Model<AlertDocument>) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.model.createIndexes();
  }

  async isEnabled(userId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(userId)) return false;
    const doc = await this.model
      .findOne({ userId: oid(userId) })
      .lean<AlertDocument>()
      .exec();
    return doc?.enabled ?? false;
  }

  async setEnabled(userId: string, cityId: string | null, enabled: boolean): Promise<void> {
    await this.model
      .updateOne(
        { userId: oid(userId) },
        { $set: { enabled, cityId: cityId ? oid(cityId) : null } },
        { upsert: true },
      )
      .exec();
  }

  async subscribers(cityId: string): Promise<string[]> {
    const docs = await this.model
      .find({ cityId: oid(cityId), enabled: true })
      .select({ userId: 1 })
      .lean<Pick<AlertDocument, 'userId'>[]>()
      .exec();
    return docs.map((d) => d.userId.toHexString());
  }

  /** Yangi kun — hisoblagich 1 dan; shu kun va limitdan kam — +1; aks holda yangilanmaydi */
  async claimDaily(userId: string, date: string, max: number): Promise<boolean> {
    const filter = { userId: oid(userId), enabled: true };
    const sameDay = await this.model
      .updateOne({ ...filter, day: date, count: { $lt: max } }, { $inc: { count: 1 } })
      .exec();
    if (sameDay.modifiedCount === 1) return true;
    // Parallel chaqiriqlarda faqat bittasi yangi kunni boshlaydi; qolganlari yuqoridagi shartga tushadi
    const newDay = await this.model
      .updateOne({ ...filter, day: { $ne: date } }, { $set: { day: date, count: 1 } })
      .exec();
    if (newDay.modifiedCount === 1) return true;
    const retry = await this.model
      .updateOne({ ...filter, day: date, count: { $lt: max } }, { $inc: { count: 1 } })
      .exec();
    return retry.modifiedCount === 1;
  }
}
