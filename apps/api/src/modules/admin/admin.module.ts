import { Module, type OnModuleInit } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TelegramMessenger } from '../../platform/telegram/telegram-messenger.js';
import { BookingModule } from '../booking/index.js';
import { CatalogModule } from '../catalog/index.js';
import { IdentityModule } from '../identity/index.js';
import { LineupModule } from '../lineup/index.js';
import { ReportingModule } from '../reporting/index.js';
import { ReviewsModule } from '../reviews/index.js';
import { SubscriptionModule } from '../subscription/index.js';
import { ModerationService } from './application/moderation.service.js';
import { broadcastIdOfTag, OwnerBroadcastService } from './application/owner-broadcast.service.js';
import { StatisticsService } from './application/statistics.service.js';
import { OwnerBroadcastStore } from './domain/owner-broadcast.js';
import {
  MongoOwnerBroadcastStore,
  OWNER_BROADCAST_MODEL,
  OwnerBroadcastSchema,
} from './infrastructure/mongo-owner-broadcast.store.js';
import { AdminGuard } from './interface/http/admin.guard.js';
import { AdminActionsController } from './interface/http/admin-actions.controller.js';
import { AdminReportsController } from './interface/http/admin-reports.controller.js';
import { ModerationNotifier } from './interface/moderation-notifier.js';
import { AdminModerationBotFeature } from './interface/telegram/admin.bot.js';
import { AdminStatsBotFeature } from './interface/telegram/admin-stats.bot.js';
import { OwnerBroadcastBotFeature } from './interface/telegram/owner-broadcast.bot.js';

/**
 * Admin (TZ 4.7): bir nechta kontekstni muvofiqlashtiruvchi yuqori qatlam — bloklash, statistika,
 * stadion jamoalariga xabar (AD-6), web paneli API'si (frontend TZ 4.2: o'qish — Reporting read
 * model'idan, amallar — kontekstlar servislari orqali). Boshqa kontekstlar Admin'ni bilmaydi.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: OWNER_BROADCAST_MODEL, schema: OwnerBroadcastSchema }]),
    IdentityModule,
    CatalogModule,
    BookingModule,
    LineupModule,
    SubscriptionModule,
    ReviewsModule,
    ReportingModule,
  ],
  controllers: [AdminReportsController, AdminActionsController],
  providers: [
    ModerationService,
    StatisticsService,
    { provide: OwnerBroadcastStore, useClass: MongoOwnerBroadcastStore },
    OwnerBroadcastService,
    ModerationNotifier,
    AdminGuard,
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
