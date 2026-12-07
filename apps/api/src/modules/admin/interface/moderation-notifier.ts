import { Injectable } from '@nestjs/common';
import { zonedParts } from '@polya/shared-kernel';
import { TelegramMessenger } from '../../../platform/telegram/telegram-messenger.js';
import type { Booking } from '../../booking/index.js';
import { CatalogQueries } from '../../catalog/index.js';
import { IdentityQueries } from '../../identity/index.js';
import { type LineupChange, LineupNotifier } from '../../lineup/index.js';
import { affectedMessages } from './telegram/admin.messages.js';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * TZ AD-2, EC-B10, EC-B11, EC-L14: bloklash oqibatlari haqida xabarlar. Bot buyruqlari va web panel
 * (`/admin/users|venues/{id}/block`) BIR XIL xabarlarni yuboradi.
 */
@Injectable()
export class ModerationNotifier {
  constructor(
    private readonly catalog: CatalogQueries,
    private readonly identity: IdentityQueries,
    private readonly messenger: TelegramMessenger,
    private readonly lineupNotifier: LineupNotifier,
  ) {}

  /** EC-B11: bekor bo'lgan bandlovlar egalariga; EC-L14: e'lonlar qatnashchilariga */
  async userBlocked(effects: { bookings: Booking[]; lineups: LineupChange[] }): Promise<void> {
    for (const b of effects.bookings) await this.notifyOwner(b);
    for (const change of effects.lineups)
      if (change.lineup.status === 'CANCELLED') await this.lineupNotifier.notifyCancelled(change);
      else await this.lineupNotifier.notifyChanges(change, null);
  }

  /** EC-B10: stadion bloklandi — o'yinchilarga sabab bilan */
  async venueBlocked(cancelled: Booking[], reason: string): Promise<void> {
    for (const b of cancelled) await this.notifyPlayer(b, reason);
  }

  /** EC-T10: egalik o'tkazildi — yangi va oldingi egaga */
  async ownershipTransferred(input: {
    venueName: string;
    previousOwnerId: string;
    newOwner: { telegramId: number; language: 'uz' | 'ru' };
  }): Promise<void> {
    await this.messenger.send(
      input.newOwner.telegramId,
      affectedMessages[input.newOwner.language].becameOwner(input.venueName),
    );
    const previous = await this.identity.contactOf(input.previousOwnerId);
    if (previous)
      await this.messenger.send(
        previous.telegramId,
        affectedMessages[previous.language].lostOwnership(input.venueName),
      );
  }

  private async describe(b: Booking): Promise<{ venue: string; when: string } | null> {
    const c = await this.catalog.pitchContext(b.pitchId);
    if (!c) return null;
    const s = zonedParts(b.range.start, c.timeZone);
    const e = zonedParts(b.range.end, c.timeZone);
    return {
      venue: c.venue.name,
      when: `${pad(s.day)}.${pad(s.month)} ${pad(s.hour)}:${pad(s.minute)}–${pad(e.hour)}:${pad(e.minute)}`,
    };
  }

  private async notifyOwner(b: Booking): Promise<void> {
    const [d, owner] = await Promise.all([this.describe(b), this.identity.contactOf(b.ownerId)]);
    if (d && owner)
      await this.messenger.send(
        owner.telegramId,
        affectedMessages[owner.language].playerBlockedToOwner(d),
      );
  }

  private async notifyPlayer(b: Booking, reason: string): Promise<void> {
    if (!b.playerId) return; // qo'lda bandlov — mehmonning Telegram'i yo'q
    const [d, player] = await Promise.all([this.describe(b), this.identity.contactOf(b.playerId)]);
    if (d && player)
      await this.messenger.send(
        player.telegramId,
        affectedMessages[player.language].venueBlockedToPlayer({ ...d, reason }),
      );
  }
}
