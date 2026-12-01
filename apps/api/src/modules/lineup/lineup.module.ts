import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BookingModule } from '../booking/index.js';
import { CatalogModule } from '../catalog/index.js';
import { LineupService } from './application/lineup.service.js';
import { LineupStore } from './domain/lineup-store.js';
import {
  LINEUP_MODEL,
  LineupSchema,
  MongoLineupStore,
} from './infrastructure/mongo-lineup.store.js';

/** "O'yinchi qidiryapmiz" (TZ 4.10, Q21): e'lonlar va qo'shilish so'rovlari. */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: LINEUP_MODEL, schema: LineupSchema }]),
    BookingModule,
    CatalogModule,
  ],
  providers: [{ provide: LineupStore, useClass: MongoLineupStore }, LineupService],
  exports: [LineupService],
})
export class LineupModule {}
