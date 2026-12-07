import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  type AdminAttentionDto,
  type AdminBookingDetailDto,
  type AdminBookingsPageDto,
  type AdminBookingsQuery,
  type AdminCampaignsDto,
  type AdminCitiesDto,
  type AdminHeatmapDto,
  type AdminLineupsPageDto,
  type AdminLineupsQuery,
  type AdminOverviewDto,
  type AdminOwnersPageDto,
  type AdminOwnersQuery,
  type AdminPeriodQuery,
  type AdminReviewsPageDto,
  type AdminReviewsQuery,
  type AdminStandingPageDto,
  type AdminStandingQuery,
  type AdminSubscriptionsPageDto,
  type AdminSubscriptionsQuery,
  type AdminTimeseriesDto,
  type AdminUserDetailDto,
  type AdminUsersPageDto,
  type AdminUsersQuery,
  type AdminVenueDetailDto,
  type AdminVenueStatsQuery,
  type AdminVenuesPageDto,
  type AdminVenuesQuery,
  adminBookingsQuerySchema,
  adminLineupsQuerySchema,
  adminOwnersQuerySchema,
  adminPeriodQuerySchema,
  adminReviewsQuerySchema,
  adminStandingQuerySchema,
  adminSubscriptionsQuerySchema,
  adminUsersQuerySchema,
  adminVenueStatsQuerySchema,
  adminVenuesQuerySchema,
} from '@polya/contracts';
import { AuthGuard } from '../../../../platform/http/auth/auth.guard.js';
import { ZodValidationPipe } from '../../../../platform/http/zod-validation.pipe.js';
import { AdminReports, InvalidPeriodError } from '../../../reporting/index.js';
import { AdminGuard } from './admin.guard.js';

/** Davr xatosi (kun mavjud emas, 366 kundan uzun) — 400, boshqa validatsiya xatolari kabi */
async function periodSafe<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof InvalidPeriodError) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: error.message });
    }
    throw error;
  }
}

function found<T>(value: T | null, code: string): T {
  if (value === null) throw new NotFoundException({ code, message: 'Not found' });
  return value;
}

/**
 * Frontend TZ 3, 4.2: admin paneli uchun o'qish endpointlari. Hisob-kitob — `reporting`
 * read model'ida (ADR-0007); bu yerda faqat validatsiya va HTTP xatolari.
 */
@Controller('admin')
@UseGuards(AuthGuard, AdminGuard)
export class AdminReportsController {
  constructor(private readonly reports: AdminReports) {}

  @Get('overview')
  overview(
    @Query(new ZodValidationPipe(adminPeriodQuerySchema)) q: AdminPeriodQuery,
  ): Promise<AdminOverviewDto> {
    return periodSafe(() => this.reports.overview(q));
  }

  @Get('timeseries')
  timeseries(
    @Query(new ZodValidationPipe(adminVenueStatsQuerySchema)) q: AdminVenueStatsQuery,
  ): Promise<AdminTimeseriesDto> {
    return periodSafe(() => this.reports.timeseries(q));
  }

  @Get('heatmap')
  heatmap(
    @Query(new ZodValidationPipe(adminVenueStatsQuerySchema)) q: AdminVenueStatsQuery,
  ): Promise<AdminHeatmapDto> {
    return periodSafe(() => this.reports.heatmap(q));
  }

  @Get('attention')
  attention(): Promise<AdminAttentionDto> {
    return this.reports.attention();
  }

  @Get('venues')
  venues(
    @Query(new ZodValidationPipe(adminVenuesQuerySchema)) q: AdminVenuesQuery,
  ): Promise<AdminVenuesPageDto> {
    return periodSafe(() => this.reports.venues(q));
  }

  @Get('venues/:id')
  async venue(
    @Param('id') id: string,
    @Query(new ZodValidationPipe(adminPeriodQuerySchema)) q: AdminPeriodQuery,
  ): Promise<AdminVenueDetailDto> {
    return found(await periodSafe(() => this.reports.venue(id, q)), 'VENUE_NOT_FOUND');
  }

  @Get('owners')
  owners(
    @Query(new ZodValidationPipe(adminOwnersQuerySchema)) q: AdminOwnersQuery,
  ): Promise<AdminOwnersPageDto> {
    return periodSafe(() => this.reports.owners(q));
  }

  @Get('bookings')
  bookings(
    @Query(new ZodValidationPipe(adminBookingsQuerySchema)) q: AdminBookingsQuery,
  ): Promise<AdminBookingsPageDto> {
    return periodSafe(() => this.reports.bookings(q));
  }

  @Get('bookings/:id')
  async booking(@Param('id') id: string): Promise<AdminBookingDetailDto> {
    return found(await this.reports.booking(id), 'BOOKING_NOT_FOUND');
  }

  @Get('users')
  users(
    @Query(new ZodValidationPipe(adminUsersQuerySchema)) q: AdminUsersQuery,
  ): Promise<AdminUsersPageDto> {
    return this.reports.users(q);
  }

  @Get('users/:id')
  async user(@Param('id') id: string): Promise<AdminUserDetailDto> {
    return found(await this.reports.user(id), 'USER_NOT_FOUND');
  }

  @Get('standing')
  standing(
    @Query(new ZodValidationPipe(adminStandingQuerySchema)) q: AdminStandingQuery,
  ): Promise<AdminStandingPageDto> {
    return this.reports.standing(q);
  }

  @Get('lineups')
  lineups(
    @Query(new ZodValidationPipe(adminLineupsQuerySchema)) q: AdminLineupsQuery,
  ): Promise<AdminLineupsPageDto> {
    return periodSafe(() => this.reports.lineups(q));
  }

  @Get('reviews')
  reviews(
    @Query(new ZodValidationPipe(adminReviewsQuerySchema)) q: AdminReviewsQuery,
  ): Promise<AdminReviewsPageDto> {
    return this.reports.reviews(q);
  }

  @Get('campaigns')
  campaigns(): Promise<AdminCampaignsDto> {
    return this.reports.campaigns();
  }

  @Get('subscriptions')
  subscriptions(
    @Query(new ZodValidationPipe(adminSubscriptionsQuerySchema)) q: AdminSubscriptionsQuery,
  ): Promise<AdminSubscriptionsPageDto> {
    return this.reports.subscriptions(q);
  }

  @Get('cities')
  cities(): Promise<AdminCitiesDto> {
    return this.reports.cities();
  }
}
