import { Injectable } from '@nestjs/common';
import { zonedParts } from '@polya/shared-kernel';
import { TelegramMessenger } from '../../../platform/telegram/telegram-messenger.js';
import {
  IdentityQueries,
  OwnerApplicationFacade,
  type OwnerApplicationSettlement,
} from '../../identity/index.js';
import { FeatureGate } from '../../subscription/index.js';
import type { Actor } from '../application/actor.js';
import { CatalogQueries } from '../application/catalog.queries.js';
import { VenueManagementService } from '../application/venue-management.service.js';
import type { Venue, VenueId } from '../domain/venue.js';
import { catalogMessages } from './telegram/catalog.messages.js';

export interface VenueReviewOutcome {
  venue: Venue;
  settlement: OwnerApplicationSettlement;
}

/**
 * TZ VC-1, AD-1: stadion (ariza) bo'yicha admin qarori — bot kartochkasi (`cat:ok/no`) va web panel
 * (`POST /admin/venues/{id}/approve|reject`) uchun BITTA oqim: holat → ariza yopiladi (tasdiqda
 * OWNER roli) → egasiga xabar (asoschi trial muddati bilan).
 * Allaqachon ko'rib chiqilgan yoki topilmagan stadion — `null`.
 */
@Injectable()
export class VenueReview {
  constructor(
    private readonly manage: VenueManagementService,
    private readonly queries: CatalogQueries,
    private readonly identity: IdentityQueries,
    private readonly applications: OwnerApplicationFacade,
    private readonly features: FeatureGate,
    private readonly messenger: TelegramMessenger,
  ) {}

  async decide(
    admin: Actor,
    venueId: string,
    approve: boolean,
    reason: string | null,
  ): Promise<VenueReviewOutcome | null> {
    let venue: Venue;
    try {
      venue = approve
        ? await this.manage.approve(admin, venueId as VenueId)
        : await this.manage.reject(admin, venueId as VenueId, reason);
    } catch {
      return null;
    }
    // TZ VC-1: ariza beruvchining stadioni — shu qaror arizaga ham tegishli (tasdiqda OWNER roli)
    const settlement = await this.applications.settle({
      userId: venue.ownerId,
      reviewerId: admin.userId,
      approve: venue.isPublic,
      reason: venue.rejectReason,
    });
    await this.notifyOwner(venue, settlement);
    return { venue, settlement };
  }

  private async notifyOwner(venue: Venue, settled: OwnerApplicationSettlement): Promise<void> {
    const owner = await this.identity.contactOf(venue.ownerId);
    if (!owner) return;
    const m = catalogMessages[owner.language];
    const text = venue.isPublic
      ? (settled.becameOwner ? m.applyApproved(venue.name) : m.venueApproved(venue.name)) +
        (await this.founderNote(venue, m))
      : settled.wasApplicant
        ? m.applyRejected(venue.name, venue.rejectReason)
        : m.venueRejected(venue.name, venue.rejectReason);
    await this.messenger.send(owner.telegramId, text);
  }

  /** TZ Q16: tasdiqdan keyin faol PREMIUM bo'lsa, muddati bilan */
  private async founderNote(venue: Venue, m: (typeof catalogMessages)['uz']): Promise<string> {
    const until = await this.features.premiumEndsAt(venue.id);
    if (!until) return '';
    const p = zonedParts(until, await this.queries.timeZoneOf(venue.cityId));
    const date = `${String(p.day).padStart(2, '0')}.${String(p.month).padStart(2, '0')}.${p.year}`;
    return `\n\n${m.founderTrial(date)}`;
  }
}
