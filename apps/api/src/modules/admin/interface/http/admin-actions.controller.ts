import {
  Body,
  ConflictException,
  Controller,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  type AdminActionResultDto,
  type AdminModerateReviewRequest,
  type AdminOptionalReasonRequest,
  type AdminPremiumRequest,
  type AdminReasonRequest,
  adminModerateReviewSchema,
  adminOptionalReasonSchema,
  adminPremiumSchema,
  adminReasonSchema,
} from '@polya/contracts';
import { AuthGuard } from '../../../../platform/http/auth/auth.guard.js';
import { ZodValidationPipe } from '../../../../platform/http/zod-validation.pipe.js';
import { type Actor, CatalogQueries, VenueReview } from '../../../catalog/index.js';
import { IdentityQueries } from '../../../identity/index.js';
import { ReviewService } from '../../../reviews/index.js';
import { FeatureGate } from '../../../subscription/index.js';
import { ModerationService } from '../../application/moderation.service.js';
import { ModerationNotifier } from '../moderation-notifier.js';
import { AdminActor, AdminGuard } from './admin.guard.js';

const venueNotFound = () =>
  new NotFoundException({ code: 'VENUE_NOT_FOUND', message: 'Venue not found' });
const userNotFound = () =>
  new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });

/**
 * Frontend TZ 3.3, 3.6, 3.9, 3.11: admin amallari. Bot buyruqlari bilan BIR XIL use case'lar va
 * xabarnomalar (VenueReview, ModerationService + ModerationNotifier, FeatureGate, ReviewService).
 */
@Controller('admin')
@UseGuards(AuthGuard, AdminGuard)
export class AdminActionsController {
  constructor(
    private readonly review: VenueReview,
    private readonly moderation: ModerationService,
    private readonly notifier: ModerationNotifier,
    private readonly features: FeatureGate,
    private readonly reviews: ReviewService,
    private readonly catalog: CatalogQueries,
    private readonly identity: IdentityQueries,
  ) {}

  @Post('venues/:id/approve')
  @HttpCode(200)
  async approve(
    @AdminActor() admin: Actor,
    @Param('id') id: string,
  ): Promise<AdminActionResultDto> {
    return this.decide(admin, id, true, null);
  }

  @Post('venues/:id/reject')
  @HttpCode(200)
  async reject(
    @AdminActor() admin: Actor,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(adminOptionalReasonSchema)) body: AdminOptionalReasonRequest,
  ): Promise<AdminActionResultDto> {
    return this.decide(admin, id, false, body.reason || null);
  }

  @Post('venues/:id/block')
  @HttpCode(200)
  async blockVenue(
    @AdminActor() admin: Actor,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonRequest,
  ): Promise<AdminActionResultDto> {
    await this.venueExists(id);
    const r = await this.moderation.blockVenue(admin, id, body.reason);
    if (!r.ok) throw conflict('ALREADY_HANDLED', 'Venue is already blocked or cannot be blocked');
    await this.notifier.venueBlocked(r.value.cancelled, body.reason);
    return { ok: true, cancelledBookings: r.value.cancelled.length };
  }

  @Post('venues/:id/unblock')
  @HttpCode(200)
  async unblockVenue(
    @AdminActor() admin: Actor,
    @Param('id') id: string,
  ): Promise<AdminActionResultDto> {
    await this.venueExists(id);
    const r = await this.moderation.unblockVenue(admin, id);
    if (!r.ok) throw conflict('ALREADY_HANDLED', 'Venue is not blocked');
    return { ok: true };
  }

  @Post('venues/:id/premium')
  @HttpCode(200)
  async premium(
    @AdminActor() admin: Actor,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(adminPremiumSchema)) body: AdminPremiumRequest,
  ): Promise<AdminActionResultDto> {
    await this.venueExists(id);
    const until = await this.features.extend(id, body.days, admin.userId);
    return { ok: true, premiumUntil: until?.toISOString() ?? null };
  }

  @Post('users/:id/block')
  @HttpCode(200)
  async blockUser(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonRequest,
  ): Promise<AdminActionResultDto> {
    const r = await this.moderation.blockUser(await this.userRef(id), body.reason);
    if (!r.ok) throw this.blockError(r.error);
    await this.notifier.userBlocked(r.value);
    return { ok: true, cancelledBookings: r.value.bookings.length };
  }

  @Post('users/:id/unblock')
  @HttpCode(200)
  async unblockUser(@Param('id') id: string): Promise<AdminActionResultDto> {
    const r = await this.moderation.unblockUser(await this.userRef(id));
    if (!r.ok) throw this.blockError(r.error);
    return { ok: true };
  }

  @Post('reviews/:id/moderate')
  @HttpCode(200)
  async moderate(
    @AdminActor() admin: Actor,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(adminModerateReviewSchema)) body: AdminModerateReviewRequest,
  ): Promise<AdminActionResultDto> {
    const r = await this.reviews.moderate(admin, id, body.visible ? 'SHOW' : 'HIDE');
    if (!r.ok) {
      throw r.error === 'NOT_FOUND'
        ? new NotFoundException({ code: 'REVIEW_NOT_FOUND', message: 'Review not found' })
        : conflict(r.error, 'Review cannot be moderated');
    }
    return { ok: true };
  }

  private async decide(
    admin: Actor,
    id: string,
    approve: boolean,
    reason: string | null,
  ): Promise<AdminActionResultDto> {
    await this.venueExists(id);
    const outcome = await this.review.decide(admin, id, approve, reason);
    if (!outcome) throw conflict('ALREADY_HANDLED', 'Venue has already been reviewed');
    return { ok: true, becameOwner: outcome.settlement.becameOwner };
  }

  private async venueExists(id: string): Promise<void> {
    if (!/^[0-9a-f]{24}$/.test(id) || !(await this.catalog.venueCard(id))) throw venueNotFound();
  }

  /** Bot buyruqlari foydalanuvchini Telegram ID bo'yicha topadi — web'dan ichki ID keladi */
  private async userRef(id: string): Promise<string> {
    const user = /^[0-9a-f]{24}$/.test(id) ? await this.identity.contactOf(id) : null;
    if (!user) throw userNotFound();
    return String(user.telegramId);
  }

  private blockError(error: 'NOT_FOUND' | 'IS_ADMIN' | 'NO_CHANGE') {
    if (error === 'NOT_FOUND') return userNotFound();
    return error === 'IS_ADMIN'
      ? conflict('IS_ADMIN', 'Admins cannot be blocked')
      : conflict('NO_CHANGE', 'Nothing changed');
  }
}
