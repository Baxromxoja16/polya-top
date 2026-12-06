import { Injectable } from '@nestjs/common';
import { Clock, err, ok, type Result } from '@polya/shared-kernel';
import { CatalogQueries } from '../../catalog/index.js';
import { IdentityQueries, type UserContactView } from '../../identity/index.js';
import {
  type BroadcastAudience,
  type BroadcastCounter,
  type OwnerBroadcast,
  OwnerBroadcastStore,
  validateBroadcastContent,
} from '../domain/owner-broadcast.js';

export const broadcastTag = (id: string) => `ob:${id}`;
export const broadcastIdOfTag = (tag: string) => (tag.startsWith('ob:') ? tag.slice(3) : null);

export type AudienceCounts = Record<BroadcastAudience, number>;

export type BroadcastError = 'EMPTY' | 'TOO_LONG' | 'NO_RECIPIENTS';

export interface PreparedBroadcast {
  broadcast: OwnerBroadcast;
  recipients: UserContactView[];
}

/**
 * TZ AD-6: Admin xabarini stadion egalari va/yoki xodimlariga tayyorlash va hisobini yuritish.
 * Oluvchilar — faol stadionlar (APPROVED, PENDING_REVIEW) jamoasi; bloklangan va botni bloklaganlar
 * o'tkazib yuboriladi; bir kishi ikkala rolda bo'lsa ham bitta xabar oladi.
 * Yuborishning o'zi — interface qatlamida (`TelegramMessenger` navbati, MK-6).
 */
@Injectable()
export class OwnerBroadcastService {
  constructor(
    private readonly store: OwnerBroadcastStore,
    private readonly catalog: CatalogQueries,
    private readonly identity: IdentityQueries,
    private readonly clock: Clock,
  ) {}

  async counts(): Promise<AudienceCounts> {
    const teams = await this.catalog.venueTeams();
    const [owners, staff] = await Promise.all([
      this.identity.reachableContacts(teams.owners),
      this.identity.reachableContacts(teams.staff),
    ]);
    return { ALL: owners.length + staff.length, OWNERS: owners.length, STAFF: staff.length };
  }

  async recipients(audience: BroadcastAudience): Promise<UserContactView[]> {
    const teams = await this.catalog.venueTeams();
    const ids =
      audience === 'OWNERS'
        ? teams.owners
        : audience === 'STAFF'
          ? teams.staff
          : [...teams.owners, ...teams.staff];
    return this.identity.reachableContacts(ids);
  }

  /** Xabarni tekshiradi, oluvchilarni aniqlaydi va yozuvni saqlaydi (yuborishdan oldin). */
  async prepare(input: {
    audience: BroadcastAudience;
    text: string;
    photo: string | null;
    adminTelegramId: number;
  }): Promise<Result<PreparedBroadcast, BroadcastError>> {
    const text = input.text.trim();
    const invalid = validateBroadcastContent(text, input.photo);
    if (invalid) return err(invalid);
    const recipients = await this.recipients(input.audience);
    if (recipients.length === 0) return err('NO_RECIPIENTS');
    const broadcast = await this.store.create({
      audience: input.audience,
      text,
      photo: input.photo,
      createdBy: input.adminTelegramId,
      recipients: recipients.length,
      createdAt: this.clock.now(),
    });
    return ok({ broadcast, recipients });
  }

  /** Hisoblagichlar: navbatga qo'yilgan, yetkazilgan, bloklagan, xato */
  async record(id: string, counter: BroadcastCounter, by = 1): Promise<void> {
    if (by > 0) await this.store.increment(id, counter, by);
  }

  find(id: string): Promise<OwnerBroadcast | null> {
    return this.store.findById(id);
  }

  recent(limit = 5): Promise<OwnerBroadcast[]> {
    return this.store.recent(limit);
  }
}
