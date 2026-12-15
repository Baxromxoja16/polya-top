import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { GeographyAdminService, GeographyQueries } from './application/geography.service.js';
import { LocationPlacementService } from './application/location-placement.service.js';
import { MapLinkReader, RedirectProbe } from './application/map-link.js';
import { AdminAreaIndex } from './domain/admin-area.js';
import { CityRepository, LandmarkRepository } from './domain/repositories.js';
import { FetchRedirectProbe } from './infrastructure/fetch-redirect.probe.js';
import {
  CITY_MODEL,
  CitySchema,
  LANDMARK_MODEL,
  LandmarkSchema,
} from './infrastructure/geography.schemas.js';
import {
  MongoCityRepository,
  MongoLandmarkRepository,
} from './infrastructure/mongo-geography.repositories.js';
import { UzAdminAreaIndex } from './infrastructure/uz-admin-area.index.js';
import { CitiesController } from './interface/http/cities.controller.js';
import { GeographyAdminBotFeature } from './interface/telegram/geography-admin.bot.js';

/**
 * Geography (TZ 4.2.1): shaharlar (viloyatlar), hududlar (shahar/tumanlar), orientirlar.
 * Shahar va hudud stadion lokatsiyasidan avtomatik yaratiladi; orientirlarni Admin boshqaradi.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CITY_MODEL, schema: CitySchema },
      { name: LANDMARK_MODEL, schema: LandmarkSchema },
    ]),
  ],
  controllers: [CitiesController],
  providers: [
    { provide: CityRepository, useClass: MongoCityRepository },
    { provide: LandmarkRepository, useClass: MongoLandmarkRepository },
    // ~2 MB chegaralar bir marta, ishga tushishda yuklanadi
    { provide: AdminAreaIndex, useFactory: () => UzAdminAreaIndex.fromBundledFile() },
    GeographyAdminService,
    GeographyQueries,
    LocationPlacementService,
    { provide: RedirectProbe, useClass: FetchRedirectProbe },
    MapLinkReader,
    GeographyAdminBotFeature,
  ],
  exports: [GeographyQueries, GeographyAdminService, LocationPlacementService, MapLinkReader],
})
export class GeographyModule {}
