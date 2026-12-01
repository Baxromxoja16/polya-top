import { Injectable } from '@nestjs/common';
import { type Language, PhoneNumber } from '@polya/shared-kernel';
import { InlineKeyboard } from 'grammy';
import { TelegramMessenger } from '../../../platform/telegram/telegram-messenger.js';
import { BookingService, formatRange, formatSum, isUnreliable } from '../../booking/index.js';
import { CatalogQueries, type PitchContext } from '../../catalog/index.js';
import { IdentityQueries, type UserContactView } from '../../identity/index.js';
import type { LineupChange } from '../application/lineup.service.js';
import { LineupAlertsService } from '../application/lineup-alerts.service.js';
import type { JoinRequest, Lineup } from '../domain/lineup.js';
import { type CardView, lineupMessages } from './telegram/lineup.messages.js';

export const lineupCallbacks = {
  view: (id: string) => `lu:v:${id}`,
  accept: (id: string, userId: string) => `lu:a:${id}:${userId}`,
  decline: (id: string, userId: string) => `lu:d:${id}:${userId}`,
  feed: 'lu:f:a:0',
} as const;

/**
 * "O'yinchi qidiryapmiz" kartochkasi va xabarnomalari (TZ 4.6, 4.10). Bot, fon jarayoni va REST
 * uchun umumiy. Xabarnoma — yon ta'sir: yetkazilmasa ham asosiy amal bekor bo'lmaydi.
 */
@Injectable()
export class LineupNotifier {
  constructor(
    private readonly catalog: CatalogQueries,
    private readonly identity: IdentityQueries,
    private readonly bookings: BookingService,
    private readonly messenger: TelegramMessenger,
    private readonly alerts: LineupAlertsService,
  ) {}

  context(lineup: Lineup): Promise<PitchContext | null> {
    return this.catalog.pitchContext(lineup.pitchId);
  }

  /** LU-4: kartochka matni */
  async card(lineup: Lineup, lang: Language, c?: PitchContext | null): Promise<string> {
    const context = c ?? (await this.context(lineup));
    const author = await this.identity.contactOf(lineup.authorId);
    return lineupMessages[lang].card(
      this.cardView(lineup, lang, context, author, await this.reputation(lineup.authorId, lang)),
    );
  }

  cardView(
    lineup: Lineup,
    lang: Language,
    c: PitchContext | null,
    author: UserContactView | null,
    reputation: string,
  ): CardView {
    const t = lineupMessages[lang];
    return {
      needed: lineup.needed,
      seatsLeft: lineup.seatsLeft,
      venue: c?.venue.name ?? '—',
      pitch: c?.pitchName ?? '',
      landmark: c?.venue.landmarkText ?? '',
      when: c ? formatRange(lineup.range, c.timeZone, lang) : '',
      level: lineup.level ? t.level(lineup.level) : null,
      cost: this.cost(lineup.costPerPerson, lang),
      note: lineup.note,
      author: author?.displayName ?? '—',
      reputation,
    };
  }

  cost(amount: number | null, lang: Language): string | null {
    if (amount === null) return null;
    return amount === 0 ? lineupMessages[lang].free : lineupMessages[lang].sum(formatSum(amount));
  }

  async reputation(userId: string, lang: Language): Promise<string> {
    const r = await this.bookings.reputationOf(userId);
    return lineupMessages[lang].reputation({ ...r, unreliable: isUnreliable(r) });
  }

  /** LU-6: e'lon egasiga — ism, necha kishi, ishonchlilik, tugmalar (raqamsiz) */
  async notifyRequest(lineup: Lineup, request: JoinRequest): Promise<void> {
    const [author, joiner, c] = await Promise.all([
      this.identity.contactOf(lineup.authorId),
      this.identity.contactOf(request.userId),
      this.context(lineup),
    ]);
    if (!author || !joiner || !c) return;
    const lang = author.language;
    const name = joiner.displayName ?? '—';
    await this.messenger.send(
      author.telegramId,
      lineupMessages[lang].toAuthorRequest({
        name,
        size: request.size,
        reputation: await this.reputation(request.userId, lang),
        venue: c.venue.name,
        when: formatRange(lineup.range, c.timeZone, lang),
      }),
      requestKeyboard(lang, lineup.id, request.userId, name),
    );
  }

  /**
   * O'zgargan so'rovlar bo'yicha qarshi tomonga xabar (LU-7, LU-8, LU-9, LU-11).
   * `actorId` — amalni bajargan odam: unga bot javobining o'zi ko'rsatiladi, xabar yuborilmaydi.
   */
  async notifyChanges(change: LineupChange, actorId: string | null): Promise<void> {
    const { lineup } = change;
    const c = await this.context(lineup);
    if (!c) return;
    const when = (lang: Language) => formatRange(lineup.range, c.timeZone, lang);
    const author = await this.identity.contactOf(lineup.authorId);
    for (const r of change.changed) {
      const joiner = await this.identity.contactOf(r.userId);
      if (!joiner) continue;
      const lang = joiner.language;
      const t = lineupMessages[lang];
      const p = { venue: c.venue.name, when: when(lang) };
      switch (r.status) {
        case 'PENDING':
          await this.notifyRequest(lineup, r);
          break;
        case 'ACCEPTED':
          if (actorId !== joiner.id)
            await this.send(
              joiner,
              t.toJoinerAccepted({
                ...p,
                landmark: c.venue.landmarkText,
                author: author?.displayName ?? '—',
                phone: phoneOf(author),
                cost: this.cost(lineup.costPerPerson, lang),
              }),
              mapKeyboard(lang, c),
            );
          if (author && actorId !== author.id)
            await this.send(
              author,
              lineupMessages[author.language].toAuthorAccepted({
                name: joiner.displayName ?? '—',
                phone: phoneOf(joiner),
                left: lineup.seatsLeft,
              }),
            );
          break;
        case 'DECLINED': {
          const text =
            lineup.status === 'CANCELLED'
              ? t.toAllCancelled(p)
              : r.declineReason === 'FULL'
                ? t.toJoinerFull(p)
                : r.declineReason === 'CLOSED'
                  ? t.toJoinerClosed(p)
                  : t.toJoinerDeclined(p);
          if (actorId !== joiner.id) await this.send(joiner, text, feedKeyboard(lang));
          break;
        }
        case 'EXPIRED':
          await this.send(joiner, t.toJoinerExpired(p), feedKeyboard(lang));
          break;
        case 'REMOVED':
          await this.send(joiner, t.toJoinerRemoved(p), feedKeyboard(lang));
          break;
        case 'LEFT':
          if (author && actorId !== author.id)
            await this.send(
              author,
              lineupMessages[author.language].toAuthorLeft({
                name: joiner.displayName ?? '—',
                left: lineup.seatsLeft,
              }),
            );
          break;
        case 'WITHDRAWN':
          break;
      }
    }
  }

  /** EC-L4: bandlov bekor — qabul qilinganlarga ham xabar (kutayotganlar `notifyChanges`da) */
  async notifyCancelled(change: LineupChange): Promise<void> {
    await this.notifyChanges(change, null);
    const c = await this.context(change.lineup);
    if (!c) return;
    for (const r of change.lineup.accepted) {
      const joiner = await this.identity.contactOf(r.userId);
      if (!joiner) continue;
      await this.send(
        joiner,
        lineupMessages[joiner.language].toAllCancelled({
          venue: c.venue.name,
          when: formatRange(change.lineup.range, c.timeZone, joiner.language),
        }),
      );
    }
  }

  /** LU-8: 2 soat javobsiz so'rov — e'lon egasiga qaror tugmalari bilan */
  async remindAuthor(lineup: Lineup, request: JoinRequest): Promise<void> {
    const [author, joiner, c] = await Promise.all([
      this.identity.contactOf(lineup.authorId),
      this.identity.contactOf(request.userId),
      this.context(lineup),
    ]);
    if (!author || !joiner || !c) return;
    const name = joiner.displayName ?? '—';
    await this.send(
      author,
      lineupMessages[author.language].toAuthorReminder({
        name,
        venue: c.venue.name,
        when: formatRange(lineup.range, c.timeZone, author.language),
      }),
      requestKeyboard(author.language, lineup.id, request.userId, name),
    );
  }

  /** LU-13: yangi e'lon — "Odam kerak"ni yoqqanlarga. @returns yuborilganlar soni */
  async sendAlerts(lineup: Lineup): Promise<number> {
    const c = await this.context(lineup);
    if (!c) return 0;
    let sent = 0;
    for (const userId of await this.alerts.recipients(lineup, c.timeZone)) {
      const user = await this.identity.contactOf(userId);
      if (!user) continue;
      const t = lineupMessages[user.language];
      await this.send(
        user,
        t.alert(await this.card(lineup, user.language, c)),
        new InlineKeyboard()
          .text(t.btnJoin, `lu:j:${lineup.id}`)
          .row()
          .text(t.btnAlertsOff, 'lu:al:x'),
      );
      sent++;
    }
    return sent;
  }

  private async send(to: UserContactView, text: string, kb?: InlineKeyboard): Promise<void> {
    if (to.botBlocked) return;
    await this.messenger.send(to.telegramId, text, kb);
  }
}

export function requestKeyboard(
  lang: Language,
  lineupId: string,
  userId: string,
  name: string,
): InlineKeyboard {
  const t = lineupMessages[lang];
  return new InlineKeyboard()
    .text(t.btnAccept(short(name)), lineupCallbacks.accept(lineupId, userId))
    .text(t.btnDecline(short(name)), lineupCallbacks.decline(lineupId, userId));
}

export function feedKeyboard(lang: Language): InlineKeyboard {
  return new InlineKeyboard().text(lineupMessages[lang].btnFeedShort, lineupCallbacks.feed);
}

export function mapUrl(c: PitchContext): string | null {
  return c.venue.location
    ? `https://maps.google.com/?q=${c.venue.location.lat},${c.venue.location.lng}`
    : null;
}

function mapKeyboard(lang: Language, c: PitchContext): InlineKeyboard | undefined {
  const url = mapUrl(c);
  return url ? new InlineKeyboard().url(lineupMessages[lang].btnMap, url) : undefined;
}

export function phoneOf(user: UserContactView | null): string {
  return user?.phone ? PhoneNumber.parse(user.phone).format() : '—';
}

/** Tugma matni uchun: uzun ismni qisqartirish */
export function short(name: string): string {
  return [...name].length > 16 ? `${[...name].slice(0, 15).join('')}…` : name;
}
