import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  type BotBlockedPage,
  type UserCounts,
  UserStatistics,
} from '../application/user-statistics.js';
import { USER_MODEL, type UserDocument } from './user.schema.js';

@Injectable()
export class MongoUserStatistics extends UserStatistics {
  constructor(@InjectModel(USER_MODEL) private readonly model: Model<UserDocument>) {
    super();
  }

  async counts(since: Date): Promise<UserCounts> {
    const [total, newSince, owners, blocked, botBlocked] = await Promise.all([
      this.model.estimatedDocumentCount().exec(),
      this.model.countDocuments({ createdAt: { $gte: since } }).exec(),
      this.model.countDocuments({ roles: 'OWNER' }).exec(),
      this.model.countDocuments({ status: 'BLOCKED' }).exec(),
      this.model.countDocuments({ botBlocked: true }).exec(),
    ]);
    return { total, newSince, owners, blocked, botBlocked };
  }

  async botBlocked(page: { limit: number; offset: number }): Promise<BotBlockedPage> {
    const filter = { botBlocked: true };
    const [docs, total] = await Promise.all([
      this.model
        .aggregate<UserDocument & { blockedAt: Date }>([
          { $match: filter },
          // Eski yozuvlarda botBlockedAt yo'q — bloklash belgisi qo'yilgan vaqt (updatedAt) olinadi
          { $addFields: { blockedAt: { $ifNull: ['$botBlockedAt', '$updatedAt'] } } },
          { $sort: { blockedAt: -1, _id: -1 } },
          { $skip: page.offset },
          { $limit: page.limit },
        ])
        .exec(),
      this.model.countDocuments(filter).exec(),
    ]);
    return {
      total,
      items: docs.map((d) => ({
        telegramId: d.telegramId,
        name: d.customName || [d.firstName, d.lastName].filter(Boolean).join(' ') || '—',
        username: d.username,
        phone: d.phone,
        roles: d.roles,
        blockedAt: d.blockedAt,
        approximate: !d.botBlockedAt,
      })),
    };
  }
}
