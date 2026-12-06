import { Module, type OnModuleInit } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TelegramMessenger } from '../../platform/telegram/telegram-messenger.js';
import { BookingModule } from '../booking/index.js';
import { CatalogModule } from '../catalog/index.js';
import { IdentityModule } from '../identity/index.js';
import { LineupModule } from '../lineup/index.js';
import { ModerationService } from './application/moderation.service.js';
import { broadcastIdOfTag, OwnerBroadcastService } from './application/owner-broadcast.service.js';
import { StatisticsService } from './application/statistics.service.js';
import { OwnerBroadcastStore } from './domain/owner-broadcast.js';
import {
  MongoOwnerBroadcastStore,
  OWNER_BROADCAST_MODEL,
  OwnerBroadcastSchema,
} from './infrastructure/mongo-owner-broadcast.store.js';
import { AdminModerationBotFeature } from './interface/telegram/admin.bot.js';
import { AdminStatsBotFeature } from './interface/telegram/admin-stats.bot.js';
import { OwnerBroadcastBotFeature } from './interface/telegram/owner-broadcast.bot.js';

/**
 * Admin (TZ 4.7): bir nechta kontekstni muvofiqlashtiruvchi yuqori qatlam — bloklash, statistika,
 * stadion jamoalariga xabar (AD-6). Boshqa kontekstlar Admin'ni bilmaydi.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: OWNER_BROADCAST_MODEL, schema: OwnerBroadcastSchema }]),
    IdentityModule,
    CatalogModule,
    BookingModule,
    LineupModule,
  ],
  providers: [
    ModerationService,
    StatisticsService,
    { provide: OwnerBroadcastStore, useClass: MongoOwnerBroadcastStore },
    OwnerBroadcastService,
    AdminModerationBotFeature,
    AdminStatsBotFeature,
    OwnerBroadcastBotFeature,
  ],
})
export class AdminModule implements OnModuleInit {
  constructor(
    private readonly messenger: TelegramMessenger,
    private readonly broadcasts: OwnerBroadcastService,
  ) {}

  /** AD-6: yetkazildi / bloklandi / xato — xabar statistikasiga */
  onModuleInit(): void {
    this.messenger.onOutcome(async (tag, _chatId, outcome) => {
      const id = broadcastIdOfTag(tag);
      if (id) await this.broadcasts.record(id, outcome);
    });
  }
}
