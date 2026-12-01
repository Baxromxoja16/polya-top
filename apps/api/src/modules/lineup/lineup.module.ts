import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BookingModule } from '../booking/index.js';
import { CatalogModule } from '../catalog/index.js';
import { GeographyModule } from '../geography/index.js';
import { IdentityModule } from '../identity/index.js';
import { LineupService } from './application/lineup.service.js';
import { LineupAlertsService } from './application/lineup-alerts.service.js';
import { LineupAlertStore, LineupStore } from './domain/lineup-store.js';
import {
  LINEUP_MODEL,
  LineupSchema,
  MongoLineupStore,
} from './infrastructure/mongo-lineup.store.js';
import {
  LINEUP_ALERT_MODEL,
  LineupAlertSchema,
  MongoLineupAlertStore,
} from './infrastructure/mongo-lineup-alert.store.js';
import { LineupsController } from './interface/http/lineups.controller.js';
import { LineupNotifier } from './interface/lineup-notifier.js';
import { LineupSweeper } from './interface/lineup-sweeper.js';
import { LineupBotFeature, LineupDeepLinkBotFeature } from './interface/telegram/lineup.bot.js';

/** "O'yinchi qidiryapmiz" (TZ 4.10, Q21): e'lonlar, qo'shilish so'rovlari, "Odam kerak" xabarlari. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: LINEUP_MODEL, schema: LineupSchema },
      { name: LINEUP_ALERT_MODEL, schema: LineupAlertSchema },
    ]),
    BookingModule,
    CatalogModule,
    GeographyModule,
    IdentityModule,
  ],
  controllers: [LineupsController],
  providers: [
    { provide: LineupStore, useClass: MongoLineupStore },
    { provide: LineupAlertStore, useClass: MongoLineupAlertStore },
    LineupService,
    LineupAlertsService,
    LineupNotifier,
    LineupSweeper,
    LineupBotFeature,
    LineupDeepLinkBotFeature,
  ],
  exports: [LineupService, LineupNotifier, LineupSweeper],
})
export class LineupModule {}
