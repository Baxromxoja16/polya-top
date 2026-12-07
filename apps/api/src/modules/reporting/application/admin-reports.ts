import type {
  AdminAttentionDto,
  AdminBookingDetailDto,
  AdminBookingsPageDto,
  AdminBookingsQuery,
  AdminCampaignsDto,
  AdminCitiesDto,
  AdminHeatmapDto,
  AdminLineupsPageDto,
  AdminLineupsQuery,
  AdminOverviewDto,
  AdminOwnersPageDto,
  AdminOwnersQuery,
  AdminPeriodQuery,
  AdminReviewsPageDto,
  AdminReviewsQuery,
  AdminStandingPageDto,
  AdminStandingQuery,
  AdminSubscriptionsPageDto,
  AdminSubscriptionsQuery,
  AdminTimeseriesDto,
  AdminUserDetailDto,
  AdminUsersPageDto,
  AdminUsersQuery,
  AdminVenueDetailDto,
  AdminVenueStatsQuery,
  AdminVenuesPageDto,
  AdminVenuesQuery,
} from '@polya/contracts';

/**
 * Admin hisobotlari porti (frontend TZ 3, ADR-0007). Faqat o'qiydi; javob — tayyor API DTO'lari
 * (CQRS read side: bu yerda domain modeli yo'q, maqsad — ko'rsatish).
 * Topilmasa `null` (controller 404 qaytaradi).
 */
export abstract class AdminReports {
  abstract overview(query: AdminPeriodQuery): Promise<AdminOverviewDto>;
  abstract timeseries(query: AdminVenueStatsQuery): Promise<AdminTimeseriesDto>;
  abstract heatmap(query: AdminVenueStatsQuery): Promise<AdminHeatmapDto>;
  abstract attention(): Promise<AdminAttentionDto>;
  abstract venues(query: AdminVenuesQuery): Promise<AdminVenuesPageDto>;
  abstract venue(id: string, query: AdminPeriodQuery): Promise<AdminVenueDetailDto | null>;
  abstract owners(query: AdminOwnersQuery): Promise<AdminOwnersPageDto>;
  abstract bookings(query: AdminBookingsQuery): Promise<AdminBookingsPageDto>;
  abstract booking(id: string): Promise<AdminBookingDetailDto | null>;
  abstract users(query: AdminUsersQuery): Promise<AdminUsersPageDto>;
  abstract user(id: string): Promise<AdminUserDetailDto | null>;
  abstract standing(query: AdminStandingQuery): Promise<AdminStandingPageDto>;
  abstract lineups(query: AdminLineupsQuery): Promise<AdminLineupsPageDto>;
  abstract reviews(query: AdminReviewsQuery): Promise<AdminReviewsPageDto>;
  abstract campaigns(): Promise<AdminCampaignsDto>;
  abstract subscriptions(query: AdminSubscriptionsQuery): Promise<AdminSubscriptionsPageDto>;
  abstract cities(): Promise<AdminCitiesDto>;
}
