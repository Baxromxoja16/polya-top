import { Injectable } from '@nestjs/common';
import { GeoPoint, Money, PhoneNumber, zonedParts } from '@polya/shared-kernel';
import { type Composer, InlineKeyboard, Keyboard } from 'grammy';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import {
  type BotFeature,
  FeatureOrder,
  TelegramFeature,
} from '../../../../platform/telegram/bot-feature.js';
import { sendMainMenu } from '../../../../platform/telegram/core.features.js';
import { coreMessages } from '../../../../platform/telegram/core.messages.js';
import { hasRole, isAdmin, splitFirstWord } from '../../../../platform/telegram/guards.js';
import {
  ADMIN_MENU,
  isMainMenuLabel,
  menuLabels,
} from '../../../../platform/telegram/main-menu.js';
import { TelegramMessenger } from '../../../../platform/telegram/telegram-messenger.js';
import { showMessage } from '../../../../platform/telegram/ui.js';
import {
  type CityId,
  GeographyQueries,
  LocationPlacementService,
  MapLinkReader,
} from '../../../geography/index.js';
import { IdentityQueries, OwnerApplicationFacade, PhoneGate } from '../../../identity/index.js';
import {
  InvalidOpeningHoursError,
  OpeningHours,
  parsePriceInput,
} from '../../../scheduling/index.js';
import { FeatureGate } from '../../../subscription/index.js';
import { CatalogQueries } from '../../application/catalog.queries.js';
import { RegisterVenueUseCase } from '../../application/register-venue.use-case.js';
import {
  LIMITS,
  type LocationSource,
  type Venue,
  type VenuePin,
  type VenueStatus,
} from '../../domain/venue.js';
import { VenueReview } from '../venue-review.js';
import { catalogMessages, formatSum } from './catalog.messages.js';
import { actorOf } from './telegram-actor.js';
import { isSkipLandmark, pinFromMessage, stadiumLocationKeyboard } from './venue-pin.input.js';

const ONB = 'catalog.onb';
/** PhoneGate davomi: raqam olingach ariza ustasi boshlanadi */
const APPLY = 'catalog.owner.apply';
type Step = 'name' | 'location' | 'landmark' | 'hours' | 'customHours' | 'price';

/** Lokatsiya olingach istalgan qadamda yangisini yuborib, nuqtani almashtirish mumkin */
const AFTER_LOCATION: readonly Step[] = ['landmark', 'hours', 'customHours', 'price'];

interface Draft {
  step?: Step;
  name?: string;
  /** Tekshirilgan (O'zbekiston ichida) stadion nuqtasi */
  lat?: number;
  lng?: number;
  src?: LocationSource;
  acc?: number | null;
  /** null — egasi o'tkazib yubordi (hudud nomi qo'yiladi) */
  landmark?: string | null;
  open?: number;
  close?: number;
}

const HOUR_PRESETS: readonly [number, number][] = [
  [8, 0],
  [16, 2],
  [7, 23],
];

const len = (s: string) => [...s.trim()].length;

const PREMIUM_USAGE = 'Foydalanish: /premium <slug> [kun]\nMasalan: /premium olmaliq-arena 30';

/**
 * TZ VC-1, VC-2: Owner paneli va stadion qo'shish (nom → lokatsiya → orientir → ish vaqti → narx).
 * Viloyat va shahar/tuman lokatsiyadan aniqlanadi — egasi faqat nuqtani yuboradi.
 * Owner bo'lmaganlar uchun "🏟 Stadion egasiman" — xuddi shu 5 qadamli usta, natijasi Owner arizasi:
 * admin BITTA kartochkani tasdiqlaydi — stadion ochiladi va OWNER roli beriladi.
 * Faqat xodimlar (STAFF) uchun shu tugmani StaffBotFeature oldinroq ushlaydi.
 */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE + 10)
export class OwnerOnboardingBotFeature implements BotFeature {
  constructor(
    private readonly register_: RegisterVenueUseCase,
    private readonly review: VenueReview,
    private readonly queries: CatalogQueries,
    private readonly identity: IdentityQueries,
    private readonly messenger: TelegramMessenger,
    private readonly features: FeatureGate,
    private readonly applications: OwnerApplicationFacade,
    private readonly phoneGate: PhoneGate,
    private readonly placement: LocationPlacementService,
    private readonly geography: GeographyQueries,
    private readonly mapLinks: MapLinkReader,
  ) {
    phoneGate.onVerified(APPLY, (ctx) => this.beginApplication(ctx));
  }

  register(bot: Composer<BotContext>): void {
    const owner = bot.filter((ctx) => hasRole(ctx, 'OWNER'));
    // Ustani Owner ham, ariza beruvchi ham o'tadi (faqat xodim — yo'q: u ariza bermaydi)
    const wizard = bot.filter((ctx) => hasRole(ctx, 'OWNER') || !hasRole(ctx, 'STAFF'));
    bot.hears(menuLabels('owner'), async (ctx) => {
      if (hasRole(ctx, 'OWNER')) return this.showPanel(ctx);
      await this.startApplication(ctx);
    });
    owner.callbackQuery('cat:panel', async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.showPanel(ctx);
    });

    owner.callbackQuery('cat:new', async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.startWizard(ctx);
    });
    wizard.callbackQuery('cat:onb:resume', async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.ask(ctx, this.draft(ctx).step ?? 'name');
    });
    wizard.callbackQuery('cat:onb:restart', async (ctx) => {
      await ctx.answerCallbackQuery();
      this.saveDraft(ctx, {});
      await this.ask(ctx, 'name');
    });

    wizard.callbackQuery(/^cat:onb:h:(\d{1,2}):(\d{1,2})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.acceptHours(ctx, OpeningHours.of(Number(ctx.match[1]), Number(ctx.match[2])));
    });
    wizard.callbackQuery('cat:onb:h:other', async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.ask(ctx, 'customHours');
    });
    wizard.callbackQuery(/^cat:onb:p:(\d+)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.submit(ctx, Number(ctx.match[1]));
    });

    wizard.on('message:text', async (ctx, next) => {
      if (ctx.session.awaiting?.kind !== ONB || isMainMenuLabel(ctx.message.text)) return next();
      await this.onText(ctx, ctx.message.text);
    });
    wizard.on('message:location', async (ctx, next) => {
      const step = this.draft(ctx).step;
      if (ctx.session.awaiting?.kind !== ONB || !step || !this.takesLocation(step)) return next();
      await this.acceptLocation(ctx, pinFromMessage(ctx.message));
    });

    // --- Admin ko'rigi (TZ VC-1, AD-1) ---
    const admin = bot.filter(isAdmin);
    const showPending = async (ctx: BotContext) => {
      const pending = await this.queries.pendingReview();
      if (pending.length === 0) return void (await ctx.reply("Ko'rib chiqiladigan stadion yo'q."));
      for (const venue of pending)
        await ctx.reply(await this.adminText(venue), { reply_markup: reviewKeyboard(venue.id) });
    };
    admin.command('pending', showPending);
    admin.hears(ADMIN_MENU.pending, showPending);
    admin.hears(ADMIN_MENU.premium, (ctx) => ctx.reply(PREMIUM_USAGE));
    // TZ 4.9: MVP'da to'lov qo'lda — Admin PREMIUM'ni uzaytiradi
    admin.command('premium', async (ctx) => {
      const [ref, daysText] = splitFirstWord(ctx.match);
      const card = ref ? await this.queries.venueCard(ref) : null;
      if (!card) return void (await ctx.reply(PREMIUM_USAGE));
      const venue = card.venue;
      if (daysText) {
        const days = Number(daysText);
        if (!Number.isInteger(days) || days < 1 || days > 366)
          return void (await ctx.reply("Kun 1…366 oralig'ida bo'lishi kerak."));
        await this.features.extend(venue.id, days, ctx.currentUser?.id ?? 'admin');
      }
      const until = await this.features.premiumEndsAt(venue.id);
      await ctx.reply(
        `🏟 ${venue.name}\n${until ? `⭐ PREMIUM — ${await this.formatDate(until, venue.cityId)} gacha` : '🆓 FREE'}`,
      );
    });
    admin.callbackQuery(/^cat:(ok|no):([0-9a-f]{24})$/, async (ctx) => {
      // TZ VC-1: web panel bilan bir xil oqim (holat → ariza → egasiga xabar)
      const outcome = await this.review.decide(
        actorOf(ctx),
        ctx.match[2] as string,
        ctx.match[1] === 'ok',
        null,
      );
      if (!outcome) {
        await ctx.answerCallbackQuery({
          text: "Allaqachon ko'rib chiqilgan yoki topilmadi",
          show_alert: true,
        });
        return;
      }
      await ctx.answerCallbackQuery();
      const verdict = outcome.venue.isPublic ? '✅ Tasdiqlandi' : '❌ Rad etildi';
      const role = outcome.settlement.becameOwner ? ' · 👤 OWNER roli berildi' : '';
      await ctx.editMessageText(
        `${ctx.callbackQuery.message?.text ?? ''}\n\n${verdict}${role} — ${ctx.from.first_name}`,
      );
    });
  }

  private async showPanel(ctx: BotContext): Promise<void> {
    const m = catalogMessages[ctx.lang];
    const venues = await this.queries.ownerVenues(ctx.currentUser?.id ?? '');
    const kb = new InlineKeyboard();
    for (const v of venues) {
      kb.text(
        `${statusLabel(ctx, v.status)} · ${v.name} · ${v.completeness()}%`,
        `cat:v:${v.id}`,
      ).row();
    }
    // Booking konteksti ekranlari (Catalog Booking'ni bilmaydi — faqat callback protokoli)
    if (venues.length)
      kb.text(m.btnPending, 'bk:own:pending').text(m.btnToday, 'bk:own:today').row();
    if (venues.length) kb.text(m.btnStanding, 'sb:own').row();
    kb.text(m.btnAddVenue, 'cat:new');
    // TZ 4.6: kunlik jadval sozlamasi — Identity (`id:daily:*`)
    if (venues.length) {
      const off = ctx.currentUser?.dailyScheduleOff ?? false;
      kb.row().text(off ? m.btnDailyOff : m.btnDailyOn, off ? 'id:daily:on' : 'id:daily:off');
    }
    await showMessage(ctx, venues.length ? m.panelTitle : `${m.panelTitle}\n\n${m.panelEmpty}`, kb);
  }

  /** TZ VC-1: Owner bo'lmagan foydalanuvchi — ariza (telefon → 4 qadamli usta) */
  private async startApplication(ctx: BotContext): Promise<void> {
    const userId = ctx.currentUser?.id;
    if (userId && (await this.applications.hasPending(userId))) {
      await ctx.reply(catalogMessages[ctx.lang].applyPending);
      return;
    }
    if (!(await this.phoneGate.require(ctx, { kind: APPLY }))) return;
    await this.beginApplication(ctx);
  }

  private async beginApplication(ctx: BotContext): Promise<void> {
    await ctx.reply(catalogMessages[ctx.lang].applyIntro);
    await this.startWizard(ctx);
  }

  /** EC-O1: tugallanmagan qoralama bo'lsa — davom ettirish yoki yangidan */
  private async startWizard(ctx: BotContext): Promise<void> {
    const draft = this.draft(ctx);
    if (draft.name) {
      const m = catalogMessages[ctx.lang];
      await ctx.reply(m.resumeDraft(draft.name), {
        reply_markup: new InlineKeyboard()
          .text(m.btnResume, 'cat:onb:resume')
          .text(m.btnRestart, 'cat:onb:restart'),
      });
      return;
    }
    await this.ask(ctx, 'name');
  }

  private takesLocation(step: Step): boolean {
    return step === 'location' || AFTER_LOCATION.includes(step);
  }

  private async onText(ctx: BotContext, text: string): Promise<void> {
    const m = catalogMessages[ctx.lang];
    const draft = this.draft(ctx);
    // Xarita havolasi / koordinata: lokatsiya qadamida va undan keyin (nuqtani almashtirish)
    const step = draft.step;
    if (step && this.takesLocation(step)) {
      const allowPlain = step === 'location';
      if (MapLinkReader.looksLikeLocation(text, allowPlain)) {
        const read = await this.mapLinks.read(text, { allowPlain });
        if (read.kind === 'point') {
          return this.acceptLocation(ctx, { location: read.point, source: 'LINK' }, true);
        }
        return void (await ctx.reply(m.mapLinkUnreadable, {
          reply_markup: stadiumLocationKeyboard(ctx),
        }));
      }
    }
    switch (step) {
      case 'name':
        if (len(text) < LIMITS.nameMin || len(text) > LIMITS.nameMax)
          return void (await ctx.reply(m.invalidName));
        this.saveDraft(ctx, { ...draft, name: text.trim() });
        return this.ask(ctx, 'location');
      case 'location':
        return void (await ctx.reply(m.locationNotText, {
          reply_markup: stadiumLocationKeyboard(ctx),
        }));
      case 'landmark':
        if (isSkipLandmark(text)) {
          this.saveDraft(ctx, { ...draft, landmark: null });
          return this.ask(ctx, 'hours');
        }
        if (len(text) < LIMITS.landmarkMin || len(text) > LIMITS.landmarkMax) {
          return void (await ctx.reply(m.invalidLandmark));
        }
        this.saveDraft(ctx, { ...draft, landmark: text.trim() });
        return this.ask(ctx, 'hours');
      case 'hours':
      case 'customHours':
        try {
          return await this.acceptHours(ctx, OpeningHours.parse(text));
        } catch (error) {
          if (error instanceof InvalidOpeningHoursError)
            return void (await ctx.reply(m.invalidHours));
          throw error;
        }
      case 'price': {
        const price = parsePriceInput(text);
        if (price.kind === 'invalid') return void (await ctx.reply(m.invalidPrice));
        if (price.kind === 'confirm') {
          await ctx.reply(m.confirmPrice(formatSum(price.amount)), {
            reply_markup: new InlineKeyboard().text(m.btnYes, `cat:onb:p:${price.amount}`),
          });
          return;
        }
        return this.submit(ctx, price.amount);
      }
      default:
        return this.ask(ctx, 'name');
    }
  }

  /**
   * Faqat tekshiradi (bazaga yozmaydi): shahar/tuman stadion yuborilganda yaratiladi.
   * Lokatsiya qadamida — keyingi savolga o'tadi; keyingi qadamlarda — nuqtani almashtirib,
   * joriy savolni qayta beradi (egasi xatoni bir xabar bilan tuzatadi).
   */
  private async acceptLocation(ctx: BotContext, pin: VenuePin, echo = false): Promise<void> {
    const m = catalogMessages[ctx.lang];
    const point = pin.location;
    const hit = this.placement.locate(point);
    if (!hit)
      return void (await ctx.reply(m.outsideCoverage, {
        reply_markup: stadiumLocationKeyboard(ctx),
      }));
    const draft = this.draft(ctx);
    this.saveDraft(ctx, {
      ...draft,
      lat: point.lat,
      lng: point.lng,
      src: pin.source ?? undefined,
      acc: pin.accuracyM ?? null,
    });
    // Havoladan olingan nuqta — egasi xaritada ko'rib tekshirsin
    if (echo) await ctx.replyWithLocation(point.lat, point.lng);
    const area = [hit.region.name[ctx.lang], hit.district?.name[ctx.lang]]
      .filter(Boolean)
      .join(' · ');
    const step = draft.step ?? 'location';
    if (step === 'location') {
      await ctx.reply(m.locationDetected(area));
      return this.ask(ctx, 'landmark');
    }
    await ctx.reply(m.locationUpdated(area));
    await this.ask(ctx, step);
  }

  private async acceptHours(ctx: BotContext, hours: OpeningHours): Promise<void> {
    const draft = this.draft(ctx);
    if (!draft.name) return this.ask(ctx, 'name');
    // Lokatsiya qadami qo'shilishidan oldingi qoralama — lokatsiyani so'raymiz
    if (draft.lat === undefined) return this.ask(ctx, 'location');
    if (draft.landmark === undefined) return this.ask(ctx, 'landmark');
    this.saveDraft(ctx, { ...draft, open: hours.openHour, close: hours.closeHour });
    // TZ EC-O3: yarim tundan o'tadigan vaqt aniq ko'rsatiladi
    await ctx.reply(catalogMessages[ctx.lang].hoursChosen(hours.format(), hours.crossesMidnight));
    await this.ask(ctx, 'price');
  }

  private async submit(ctx: BotContext, amount: number): Promise<void> {
    const m = catalogMessages[ctx.lang];
    const draft = this.draft(ctx);
    if (
      !draft.name ||
      draft.landmark === undefined ||
      draft.open === undefined ||
      draft.close === undefined
    ) {
      return this.ask(ctx, 'name');
    }
    if (draft.lat === undefined || draft.lng === undefined) return this.ask(ctx, 'location');
    // Idempotentlik: "Ha" ikki marta bosilsa, ikkinchisida qoralama yo'q — ikkinchi stadion yaratilmaydi
    this.saveDraft(ctx, undefined);
    ctx.session.awaiting = undefined;

    const applicant = !hasRole(ctx, 'OWNER');
    if (applicant && (await this.applications.hasPending(ctx.currentUser?.id ?? ''))) {
      return void (await sendMainMenu(ctx, m.applyPending));
    }
    const result = await this.register_.execute({
      actor: actorOf(ctx),
      name: draft.name,
      landmarkText: draft.landmark,
      pin: {
        location: GeoPoint.of(draft.lat, draft.lng),
        source: draft.src ?? null,
        accuracyM: draft.acc ?? null,
      },
      hours: OpeningHours.of(draft.open, draft.close),
      pricePerHour: Money.of(amount),
      asApplicant: applicant,
    });
    if (!result.ok) {
      if (result.error === 'OUTSIDE_COVERAGE') {
        this.saveDraft(ctx, { ...draft, lat: undefined, lng: undefined, src: undefined });
        await ctx.reply(m.outsideCoverage);
        return this.ask(ctx, 'location');
      }
      this.saveDraft(ctx, { ...draft, step: 'price' });
      const text = {
        CITY_REQUIRED: m.cityRequired,
        CITY_INACTIVE: m.cityInactive,
        PHONE_REQUIRED: m.phoneRequired,
        NOT_OWNER: m.notOwner,
      }[result.error];
      return void (await sendMainMenu(ctx, text));
    }
    const { venue, sameNameVenues } = result.value;
    if (applicant) {
      // Ariza = shu stadion; admin uni stadion kartochkasi orqali tasdiqlaydi
      if (ctx.from) {
        await this.applications.submit({
          telegramId: ctx.from.id,
          note: `${venue.name} — ${venue.landmarkText}`,
        });
      }
      await sendMainMenu(ctx, m.applySubmitted(venue.name));
    } else {
      await sendMainMenu(ctx, m.submitted(venue.name));
      await ctx.reply('👇', {
        reply_markup: new InlineKeyboard().text(m.btnManage, `cat:v:${venue.id}`),
      });
    }
    const warning = sameNameVenues.length
      ? `\n\n⚠️ Shu shaharda nomi bir xil stadion bor: ${sameNameVenues.map((v) => `«${v.name}» (${v.landmarkText})`).join(', ')}`
      : '';
    await this.messenger.sendToMany(
      this.identity.adminTelegramIds(),
      `${await this.adminText(venue, { hours: OpeningHours.of(draft.open, draft.close).format(), amount })}${warning}`,
      reviewKeyboard(venue.id),
    );
  }

  private async ask(ctx: BotContext, step: Step): Promise<void> {
    const m = catalogMessages[ctx.lang];
    this.saveDraft(ctx, { ...this.draft(ctx), step });
    ctx.session.awaiting = { kind: ONB };
    const cancel = new Keyboard().text(coreMessages[ctx.lang].cancel).resized().oneTime();
    if (step === 'name') return void (await ctx.reply(m.askName, { reply_markup: cancel }));
    if (step === 'location')
      return void (await ctx.reply(m.askLocation, { reply_markup: stadiumLocationKeyboard(ctx) }));
    if (step === 'landmark') {
      const skip = new Keyboard()
        .text(m.btnSkipLandmark)
        .row()
        .text(coreMessages[ctx.lang].cancel)
        .resized()
        .oneTime();
      return void (await ctx.reply(m.askLandmark, { reply_markup: skip }));
    }
    if (step === 'customHours')
      return void (await ctx.reply(m.askCustomHours, { reply_markup: cancel }));
    if (step === 'price') return void (await ctx.reply(m.askPrice, { reply_markup: cancel }));
    const kb = new InlineKeyboard();
    for (const [o, c] of HOUR_PRESETS)
      kb.text(OpeningHours.of(o, c).format(), `cat:onb:h:${o}:${c}`).row();
    kb.text(m.btnOtherHours, 'cat:onb:h:other');
    await ctx.reply(m.askHours, { reply_markup: kb });
  }

  private async adminText(
    venue: Venue,
    extra?: { hours: string; amount: number },
  ): Promise<string> {
    const owner = await this.identity.contactOf(venue.ownerId);
    const phone = owner?.phone ? PhoneNumber.parse(owner.phone).format() : '—';
    const applicant = await this.applications.hasPending(venue.ownerId);
    return [
      applicant
        ? '🆕 Stadion egasi arizasi — tasdiqlansa, OWNER roli beriladi va stadion ochiladi'
        : '🆕 Yangi stadion — tasdiqlash kerak',
      '',
      `🏟 ${venue.name} · 🔗 ${venue.slug}`,
      ...(await this.areaLines(venue)),
      `📍 ${venue.landmarkText}`,
      ...(extra ? [`🕒 ${extra.hours}`, `💰 ${formatSum(extra.amount)} so'm/soat`] : []),
      `👤 ${owner?.displayName ?? '—'} · 📱 ${phone}`,
    ].join('\n');
  }

  /** Admin kartochkasi: lokatsiyadan aniqlangan hudud va xaritadagi nuqta */
  private async areaLines(venue: Venue): Promise<string[]> {
    const city = await this.geography.getCity(venue.cityId as CityId);
    const district = city?.districts.find((d) => d.id === venue.districtId);
    const area = [city?.name.uz, district?.name.uz].filter(Boolean).join(' · ');
    const loc = venue.location;
    return [
      ...(area ? [`🗺 ${area}`] : []),
      ...(loc
        ? [`🧭 https://maps.google.com/?q=${loc.lat},${loc.lng}${pinSourceLabel(venue)}`]
        : []),
    ];
  }

  private async formatDate(instant: Date, cityId: string): Promise<string> {
    const p = zonedParts(instant, await this.queries.timeZoneOf(cityId));
    return `${String(p.day).padStart(2, '0')}.${String(p.month).padStart(2, '0')}.${p.year}`;
  }

  private draft(ctx: BotContext): Draft {
    return (ctx.session.drafts?.[ONB] as Draft | undefined) ?? {};
  }

  private saveDraft(ctx: BotContext, draft: Draft | undefined): void {
    const drafts = { ...(ctx.session.drafts ?? {}) };
    if (draft) drafts[ONB] = { ...draft };
    else delete drafts[ONB];
    ctx.session.drafts = drafts;
  }
}

/** Admin uchun: nuqta qanchalik ishonchli (GPS — joyida turib; xarita/havola — qo'lda) */
function pinSourceLabel(venue: Venue): string {
  switch (venue.locationSource) {
    case 'GPS':
      return venue.locationAccuracyM !== null ? ` (GPS ±${venue.locationAccuracyM} m)` : ' (GPS)';
    case 'MAP':
      return ' (xaritada belgilangan)';
    case 'LINK':
      return ' (havoladan)';
    default:
      return '';
  }
}

function reviewKeyboard(venueId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ Tasdiqlash', `cat:ok:${venueId}`)
    .text('❌ Rad etish', `cat:no:${venueId}`);
}

export function statusLabel(ctx: BotContext, status: VenueStatus): string {
  const m = catalogMessages[ctx.lang];
  return {
    PENDING_REVIEW: m.statusPending,
    APPROVED: m.statusApproved,
    REJECTED: m.statusRejected,
    ARCHIVED: m.statusArchived,
    BLOCKED: m.statusBlocked,
  }[status];
}
