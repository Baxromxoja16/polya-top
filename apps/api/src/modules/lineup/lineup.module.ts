import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BookingModule } from '../booking/index.js';
import { CatalogModule } from '../catalog/index.js';
import { GeographyModule } from '../geography/index.js';
import { IdentityModule } from '../identity/index.js';
import { LineupService } from './application/lineup.service.js';
import { LineupStore } from './domain/lineup-store.js';
import {
  LINEUP_MODEL,
  LineupSchema,
  MongoLineupStore,
} from './infrastructure/mongo-lineup.store.js';
import { LineupNotifier } from './interface/lineup-notifier.js';
import { LineupBotFeature, LineupDeepLinkBotFeature } from './interface/telegram/lineup.bot.js';

/** "O'yinchi qidiryapmiz" (TZ 4.10, Q21): e'lonlar va qo'shilish so'rovlari. */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: LINEUP_MODEL, schema: LineupSchema }]),
    BookingModule,
    CatalogModule,
    GeographyModule,
    IdentityModule,
  ],
  providers: [
    { provide: LineupStore, useClass: MongoLineupStore },
    LineupService,
    LineupNotifier,
    LineupBotFeature,
    LineupDeepLinkBotFeature,
  ],
  exports: [LineupService, LineupNotifier],
})
export class LineupModule {}
