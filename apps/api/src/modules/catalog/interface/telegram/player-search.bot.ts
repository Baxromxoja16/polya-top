import { Injectable, Logger } from '@nestjs/common';
import { GeoPoint } from '@polya/shared-kernel';
import { type Composer, GrammyError, InlineKeyboard, Keyboard } from 'grammy';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import {
  type BotFeature,
  FeatureOrder,
  TelegramFeature,
} from '../../../../platform/telegram/bot-feature.js';
import { sendMainMenu } from '../../../../platform/telegram/core.features.js';
import { coreMessages } from '../../../../platform/telegram/core.messages.js';
import { hasRole } from '../../../../platform/telegram/guards.js';
import { isMainMenuLabel, menuLabels } from '../../../../platform/telegram/main-menu.js';
import { type CityId, GeographyQueries } from '../../../geography/index.js';
import {
  CatalogQueries,
  type SearchInput,
  type VenueListItem,
} from '../../application/catalog.queries.js';
import { FavoritesService } from '../../application/favorites.service.js';
import { searchMessages } from './player-search.messages.js';
import { listLine, venueCardText } from './venue-card.view.js';

const SEARCH = 'catalog.search';
const AWAIT_NEARBY = 'catalog.nearby';
const PAGE = 5;

const wrapIndex = (index: number, total: number) => ((index % total) + total) % total;

interface SearchState {
  /** Shahar bo'yicha qidiruvda tanlangan shahar (aks holda — foydalanuvchi shahri, CT-5) */
  cityId?: string;
  query?: string;
  lat?: number;
  lng?: number;
  districtId?: string;
  landmarkId?: string;
}

/** TZ VC-4…VC-7: o'yinchi qidiruvi, natijalar ro'yxati va stadion kartochkasi. */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE + 20)
export class PlayerSearchBotFeature implements BotFeature {
  readonly #logger = new Logger(PlayerSearchBotFeature.name);

  constructor(
    private readonly catalog: CatalogQueries,
    private readonly geography: GeographyQueries,
    private readonly favorites: FavoritesService,
  ) {}

  register(bot: Composer<BotContext>): void {
    bot.hears(menuLabels('nearby'), async (ctx) => {
      const m = searchMessages[ctx.lang];
      ctx.session.awaiting = { kind: AWAIT_NEARBY };
      await ctx.reply(m.askLocation, {
        reply_markup: new Keyboard()
          .requestLocation(m.btnSendLocation)
          .row()
          .text(m.btnByCity)
          .row()
          .text(coreMessages[ctx.lang].cancel)
          .resized()
          .oneTime(),
      });
    });

    // Eski klaviaturalar (yangilanishdan oldin yuborilgan) ham ishlaydi
    const byCityLabels = [
      searchMessages.uz.btnByCity,
      searchMessages.ru.btnByCity,
      "🏙 Shahar bo'yicha",
      '🏙 По городу',
    ];
    bot.hears(byCityLabels, (ctx) => this.showCities(ctx));
    // Shahar tanlandi: hududlari bo'lsa — hudud tanlovi, aks holda butun shahar
    bot.callbackQuery(/^cat:scity:([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.chooseInCity(ctx, ctx.match[1] as string);
    });
    bot.callbackQuery(/^cat:sca:([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.run(ctx, { cityId: ctx.match[1] as string }, 0);
    });
    bot.callbackQuery(/^cat:scd:([0-9a-f]{24}):([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.run(
        ctx,
        { cityId: ctx.match[1] as string, districtId: ctx.match[2] as string },
        0,
      );
    });

    bot.on('message:location', async (ctx) => {
      ctx.session.awaiting = undefined;
      const { latitude: lat, longitude: lng } = ctx.message.location;
      await sendMainMenu(ctx, '📍');
      await this.run(ctx, { lat, lng }, 0);
    });

    bot.callbackQuery(/^cat:sd:([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.run(ctx, { districtId: ctx.match[1] as string }, 0);
    });
    bot.callbackQuery(/^cat:lm:([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.run(ctx, { landmarkId: ctx.match[1] as string }, 0);
    });
    bot.callbackQuery(/^cat:more:(\d+)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.run(ctx, this.state(ctx), Number(ctx.match[1]));
    });

    bot.callbackQuery(/^cat:c:([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await this.showCard(ctx, ctx.match[1] as string);
    });
    bot.callbackQuery(/^cat:noop$/, async (ctx) => {
      await ctx.answerCallbackQuery();
    });
    bot.callbackQuery(/^cat:ph:([0-9a-f]{24}):(\d+)$/, async (ctx) => {
      await this.switchPhoto(ctx, ctx.match[1] as string, Number(ctx.match[2]));
    });
    bot.callbackQuery(/^cat:loc:([0-9a-f]{24})$/, async (ctx) => {
      const card = await this.catalog.venueCard(ctx.match[1] as string);
      const location = card?.venue.location;
      if (!card || !location) {
        return void (await ctx.answerCallbackQuery({
          text: searchMessages[ctx.lang].noLocation,
          show_alert: true,
        }));
      }
      await ctx.answerCallbackQuery();
      await ctx.replyWithVenue(
        location.lat,
        location.lng,
        card.venue.name,
        card.venue.landmarkText,
      );
    });

    // TZ VC-8: sevimlilar (rasm slideri bo'lsa joriy rasm indeksi saqlanadi)
    bot.callbackQuery(/^cat:fav:([0-9a-f]{24})(?::(\d+))?$/, async (ctx) => {
      const userId = ctx.currentUser?.id;
      if (!userId) return;
      const venueId = ctx.match[1] as string;
      const rawIndex = ctx.match[2];
      const m = searchMessages[ctx.lang];
      const isFavorite = await this.favorites.toggle(userId, venueId);
      let photo: { index: number; total: number } | undefined;
      if (rawIndex !== undefined) {
        const card = await this.catalog.venueCard(venueId);
        const total = card?.venue.photos.length ?? 0;
        if (total > 1) photo = { index: wrapIndex(Number(rawIndex), total), total };
      }
      await ctx.answerCallbackQuery({ text: isFavorite ? m.favoriteAdded : m.favoriteRemoved });
      await ctx
        .editMessageReplyMarkup({
          reply_markup: this.cardKeyboard(ctx, venueId, isFavorite, photo),
        })
        .catch(() => undefined);
    });
    bot.hears(menuLabels('favorites'), async (ctx) => {
      const m = searchMessages[ctx.lang];
      const items = await this.favorites.list(ctx.currentUser?.id ?? '', this.catalog);
      if (items.length === 0) return void (await ctx.reply(m.favoritesEmpty));
      await this.replyList(ctx, m.favorites, items, 0, false);
    });

    // Erkin matn — qidiruv so'rovi (TZ VC-4: "21 maktab", "bozor yonida", stadion nomi)
    bot.on('message:text', async (ctx, next) => {
      const text = ctx.message.text;
      if (ctx.session.awaiting || isMainMenuLabel(text) || text.startsWith('/')) return next();
      await this.run(ctx, { query: text.slice(0, 100) }, 0);
    });
  }

  /** Deep link va boshqa joylardan ochiladi. */
  async showCard(ctx: BotContext, venueIdOrSlug: string): Promise<boolean> {
    const m = searchMessages[ctx.lang];
    const card = await this.catalog.venueCard(venueIdOrSlug);
    const canPreview =
      card && (card.venue.ownerId === ctx.currentUser?.id || hasRole(ctx, 'ADMIN'));
    if (!card || (!card.venue.isPublic && !canPreview)) {
      await ctx.reply(m.notAvailable);
      return false;
    }
    const userId = ctx.currentUser?.id;
    const favorite = userId ? await this.favorites.isFavorite(userId, card.venue.id) : false;
    const kb = this.cardKeyboard(ctx, card.venue.id, favorite);
    const text = venueCardText(card, ctx.lang);
    const photos = card.venue.photos;
    const firstPhoto = photos[0];
    // Telegram caption chegarasi 1024 belgi
    if (firstPhoto && text.length <= 1024) {
      try {
        await ctx.replyWithPhoto(firstPhoto, {
          caption: text,
          reply_markup: this.cardKeyboard(ctx, card.venue.id, favorite, {
            index: 0,
            total: photos.length,
          }),
        });
        return true;
      } catch (error) {
        // file_id faqat uni qabul qilgan botda ishlaydi (boshqa token/bazadan ko'chirilgan rasm) —
        // kartochka rasmsiz chiqadi, foydalanuvchi xatoni ko'rmaydi
        if (!(error instanceof GrammyError && error.error_code === 400)) throw error;
        this.#logger.warn(
          { venueId: card.venue.id, err: error.description },
          'Venue photo rejected',
        );
      }
    }
    await ctx.reply(text, { reply_markup: kb });
    return true;
  }

  /** Kartochkadagi rasm slideri: shu xabarning o'zida media'ni almashtiradi */
  private async switchPhoto(ctx: BotContext, venueId: string, requested: number): Promise<void> {
    const m = searchMessages[ctx.lang];
    const card = await this.catalog.venueCard(venueId);
    const canPreview =
      card && (card.venue.ownerId === ctx.currentUser?.id || hasRole(ctx, 'ADMIN'));
    if (!card || (!card.venue.isPublic && !canPreview) || card.venue.photos.length === 0) {
      await ctx.answerCallbackQuery({ text: m.notAvailable, show_alert: true });
      return;
    }
    const photos = card.venue.photos;
    const index = wrapIndex(requested, photos.length);
    const media = photos[index] as string;
    const text = venueCardText(card, ctx.lang);
    const userId = ctx.currentUser?.id;
    const favorite = userId ? await this.favorites.isFavorite(userId, card.venue.id) : false;
    const kb = this.cardKeyboard(ctx, card.venue.id, favorite, { index, total: photos.length });
    try {
      await ctx.editMessageMedia(
        { type: 'photo', media, ...(text.length <= 1024 ? { caption: text } : {}) },
        { reply_markup: kb },
      );
      await ctx.answerCallbackQuery();
    } catch (error) {
      if (!(error instanceof GrammyError && error.error_code === 400)) throw error;
      if (error.description.includes('message is not modified')) {
        await ctx.answerCallbackQuery();
        return;
      }
      this.#logger.warn(
        { venueId: card.venue.id, index, err: error.description },
        'Venue slider photo rejected',
      );
      await ctx.answerCallbackQuery();
    }
  }

  /** Yaqin atrofdagi → shahar bo'yicha: Admin qo'shgan faol shaharlar (Q9) */
  private async showCities(ctx: BotContext): Promise<void> {
    const m = searchMessages[ctx.lang];
    ctx.session.awaiting = undefined;
    const cities = await this.geography.listCities({ activeOnly: true });
    if (cities.length === 0) return void (await sendMainMenu(ctx, m.noCities));
    await sendMainMenu(ctx, '🏙');
    if (cities.length === 1) return this.chooseInCity(ctx, cities[0]?.id as string);
    const kb = new InlineKeyboard();
    for (const c of cities) kb.text(c.name[ctx.lang], `cat:scity:${c.id}`).row();
    await ctx.reply(m.chooseSearchCity, { reply_markup: kb });
  }

  /** Hududlar qo'shilgan bo'lsa — "butun shahar" yoki hudud; aks holda darhol shahar natijalari */
  private async chooseInCity(ctx: BotContext, cityId: string): Promise<void> {
    const m = searchMessages[ctx.lang];
    const city = await this.geography.getCity(cityId as CityId);
    if (!city?.isActive) return void (await ctx.reply(m.noCities));
    const districts = city.districts.filter((d) => d.isActive);
    if (districts.length === 0) return this.run(ctx, { cityId }, 0);
    const kb = new InlineKeyboard().text(m.btnWholeCity(city.name[ctx.lang]), `cat:sca:${cityId}`);
    for (const d of districts) kb.row().text(d.name[ctx.lang], `cat:scd:${cityId}:${d.id}`);
    await ctx.reply(m.chooseDistrict, { reply_markup: kb });
  }

  private async run(ctx: BotContext, state: SearchState, offset: number): Promise<void> {
    const m = searchMessages[ctx.lang];
    const cityId = state.cityId ?? (await this.cityOf(ctx));
    if (!cityId) return;
    this.saveState(ctx, state);

    const input: SearchInput = { cityId, limit: PAGE, offset };
    if (state.query) input.query = state.query;
    if (state.districtId) input.districtId = state.districtId;
    if (state.landmarkId) input.landmarkId = state.landmarkId;
    if (state.lat !== undefined && state.lng !== undefined)
      input.near = GeoPoint.of(state.lat, state.lng);

    const out = await this.catalog.search(input);

    if (out.landmarkChoices.length > 0 && offset === 0) {
      const kb = new InlineKeyboard();
      for (const l of out.landmarkChoices.slice(0, 8))
        kb.text(l.name[ctx.lang], `cat:lm:${l.id}`).row();
      await ctx.reply(m.chooseLandmark, { reply_markup: kb });
      return;
    }
    if (out.hits.length === 0) {
      if (offset > 0) return;
      const any = state.query || state.districtId || state.landmarkId || state.lat !== undefined;
      const allInCity = any ? await this.catalog.search({ cityId, limit: 1 }) : out;
      await ctx.reply(allInCity.hits.length === 0 ? m.noVenuesInCity : m.nothingFound);
      return;
    }

    const city =
      state.districtId || state.cityId ? await this.geography.getCity(cityId as CityId) : null;
    const title =
      state.landmarkId || out.usedLandmark
        ? m.titleLandmark(out.usedLandmark?.name[ctx.lang] ?? '')
        : state.query
          ? m.titleQuery(state.query)
          : state.lat !== undefined
            ? m.titleNearby
            : state.districtId
              ? m.titleDistrict(
                  city?.districts.find((d) => d.id === state.districtId)?.name[ctx.lang] ?? '',
                )
              : state.cityId
                ? m.titleCity(city?.name[ctx.lang] ?? '')
                : m.titleAll;

    await this.replyList(ctx, m.results(title), out.hits, offset, out.hits.length === PAGE);
  }

  private async replyList(
    ctx: BotContext,
    title: string,
    items: VenueListItem[],
    offset: number,
    more: boolean,
  ): Promise<void> {
    const lines = items.map((h, i) => listLine(h, offset + i + 1, ctx.lang));
    const kb = new InlineKeyboard();
    items.forEach((h, i) => {
      kb.text(`${offset + i + 1}. ${h.venue.name}`, `cat:c:${h.venue.id}`);
      if (i % 2 === 1) kb.row();
    });
    if (more) kb.row().text(searchMessages[ctx.lang].btnMore, `cat:more:${offset + PAGE}`);
    await ctx.reply(`${title}\n\n${lines.join('\n\n')}`, { reply_markup: kb });
  }

  private cardKeyboard(
    ctx: BotContext,
    venueId: string,
    favorite: boolean,
    photo?: { index: number; total: number },
  ): InlineKeyboard {
    const m = searchMessages[ctx.lang];
    const kb = new InlineKeyboard();
    if (photo && photo.total > 1) {
      const prev = wrapIndex(photo.index - 1, photo.total);
      const next = wrapIndex(photo.index + 1, photo.total);
      kb.text('◀️', `cat:ph:${venueId}:${prev}`)
        .text(`${photo.index + 1} / ${photo.total}`, 'cat:noop')
        .text('▶️', `cat:ph:${venueId}:${next}`)
        .row();
    }
    const favData =
      photo && photo.total > 1 ? `cat:fav:${venueId}:${photo.index}` : `cat:fav:${venueId}`;
    return kb
      .text(m.btnSlots, `cat:av:${venueId}`)
      .text(m.btnReviews, `rv:list:${venueId}:0`)
      .row()
      .text(m.btnLocation, `cat:loc:${venueId}`)
      .text(favorite ? m.btnUnfavorite : m.btnFavorite, favData);
  }

  /** TZ CT-5: qidiruv foydalanuvchi shahri doirasida. */
  private async cityOf(ctx: BotContext): Promise<string | null> {
    const cityId = ctx.currentUser?.cityId ?? null;
    if (cityId) return cityId;
    const cities = await this.geography.listCities({ activeOnly: true });
    await ctx.reply(searchMessages[ctx.lang][cities.length ? 'chooseCity' : 'noCities']);
    return null;
  }

  private state(ctx: BotContext): SearchState {
    return (ctx.session.drafts?.[SEARCH] as SearchState | undefined) ?? {};
  }

  private saveState(ctx: BotContext, state: SearchState): void {
    ctx.session.drafts = { ...(ctx.session.drafts ?? {}), [SEARCH]: { ...state } };
  }
}

/** TZ 5.4: deep link `t.me/<bot>?start=v_<slug>` — stadion o'z Instagram'iga qo'yadigan havola. */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE - 5)
export class VenueDeepLinkBotFeature implements BotFeature {
  constructor(private readonly search: PlayerSearchBotFeature) {}

  register(bot: Composer<BotContext>): void {
    bot.command('start', async (ctx, next) => {
      const payload = ctx.match.trim();
      if (!payload.startsWith('v_')) return next();
      await this.search.showCard(ctx, payload.slice(2));
      await sendMainMenu(ctx);
    });
  }
}
