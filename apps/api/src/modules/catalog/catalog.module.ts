import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { GeographyModule } from '../geography/index.js';
import { IdentityModule } from '../identity/index.js';
import { SchedulingModule } from '../scheduling/index.js';
import { SubscriptionModule } from '../subscription/index.js';
import { CatalogQueries } from './application/catalog.queries.js';
import { FavoritesService } from './application/favorites.service.js';
import { FreeSearchService } from './application/free-search.service.js';
import { RegisterVenueUseCase } from './application/register-venue.use-case.js';
import { StaffInviteStore, StaffService } from './application/staff.service.js';
import { VenueManagementService } from './application/venue-management.service.js';
import { VenueRatingUpdater } from './application/venue-rating.updater.js';
import { FavoritesRepository } from './domain/favorites.js';
import { PitchRepository, VenueRepository } from './domain/repositories.js';
import {
  PITCH_MODEL,
  PitchSchema,
  VENUE_MODEL,
  VenueSchema,
} from './infrastructure/catalog.schemas.js';
import {
  MongoPitchRepository,
  MongoVenueRepository,
} from './infrastructure/mongo-catalog.repositories.js';
import {
  FAVORITE_MODEL,
  FavoriteSchema,
  MongoFavoritesRepository,
} from './infrastructure/mongo-favorites.repository.js';
import { RedisStaffInviteStore } from './infrastructure/redis-staff-invite.store.js';
import { PitchesController } from './interface/http/pitches.controller.js';
import { VenuesController } from './interface/http/venues.controller.js';
import { PremiumReminder } from './interface/premium-reminder.js';
import { ProfileReminder } from './interface/profile-reminder.js';
import { OwnerOnboardingBotFeature } from './interface/telegram/owner-onboarding.bot.js';
import { OwnerScheduleBotFeature } from './interface/telegram/owner-schedule.bot.js';
import { OwnerVenueBotFeature } from './interface/telegram/owner-venue.bot.js';
import { PlayerAvailabilityBotFeature } from './interface/telegram/player-availability.bot.js';
import {
  PlayerSearchBotFeature,
  VenueDeepLinkBotFeature,
} from './interface/telegram/player-search.bot.js';
import { StaffBotFeature } from './interface/telegram/staff.bot.js';
import { VenueReview } from './interface/venue-review.js';

/** Venue Catalog (TZ 4.2): stadionlar, maydonlar, qidiruv. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: VENUE_MODEL, schema: VenueSchema },
      { name: PITCH_MODEL, schema: PitchSchema },
      { name: FAVORITE_MODEL, schema: FavoriteSchema },
    ]),
    GeographyModule,
    SchedulingModule,
    IdentityModule,
    SubscriptionModule,
  ],
  controllers: [VenuesController, PitchesController],
  providers: [
    { provide: VenueRepository, useClass: MongoVenueRepository },
    { provide: PitchRepository, useClass: MongoPitchRepository },
    { provide: FavoritesRepository, useClass: MongoFavoritesRepository },
    FavoritesService,
    FreeSearchService,
    RegisterVenueUseCase,
    VenueManagementService,
    CatalogQueries,
    VenueRatingUpdater,
    OwnerOnboardingBotFeature,
    OwnerVenueBotFeature,
    OwnerScheduleBotFeature,
    PlayerSearchBotFeature,
    PlayerAvailabilityBotFeature,
    VenueDeepLinkBotFeature,
    PremiumReminder,
    ProfileReminder,
    { provide: StaffInviteStore, useClass: RedisStaffInviteStore },
    StaffService,
    StaffBotFeature,
    VenueReview,
  ],
  exports: [
    CatalogQueries,
    VenueRatingUpdater,
    PremiumReminder,
    ProfileReminder,
    VenueManagementService,
    VenueReview,
  ],
})
export class CatalogModule {}
