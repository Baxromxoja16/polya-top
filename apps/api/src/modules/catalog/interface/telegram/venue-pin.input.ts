import { GeoPoint } from '@polya/shared-kernel';
import { Keyboard } from 'grammy';
import type { Location, Venue as TelegramVenue } from 'grammy/types';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import { coreMessages } from '../../../../platform/telegram/core.messages.js';
import type { VenuePin } from '../../domain/venue.js';
import { catalogMessages } from './catalog.messages.js';

/**
 * Telegram lokatsiya xabaridan stadion nuqtasi.
 * "Joriy joylashuv" (tugma yoki 📎 → joriy) aniqlik (`horizontal_accuracy`) bilan keladi — GPS;
 * xaritada surib tanlangan nuqta yoki joy (venue) aniqliksiz — MAP.
 */
export function pinFromMessage(message: { location: Location; venue?: TelegramVenue }): VenuePin {
  const { latitude, longitude, horizontal_accuracy, live_period } = message.location;
  const gps = !message.venue && (horizontal_accuracy !== undefined || live_period !== undefined);
  return {
    location: GeoPoint.of(latitude, longitude),
    source: gps ? 'GPS' : 'MAP',
    accuracyM: gps ? (horizontal_accuracy ?? null) : null,
  };
}

/** "📍 Men hozir stadiondaman" (joriy GPS) + bekor qilish. Boshqa joyda — 📎 yoki havola. */
export function stadiumLocationKeyboard(ctx: BotContext): Keyboard {
  return new Keyboard()
    .requestLocation(catalogMessages[ctx.lang].btnAtStadium)
    .row()
    .text(coreMessages[ctx.lang].cancel)
    .resized()
    .oneTime();
}

/** Orientir qadamidagi "⏭ O'tkazib yuborish" tugmasi (til almashgan bo'lsa ham) */
export function isSkipLandmark(text: string): boolean {
  const t = text.trim();
  return t === catalogMessages.uz.btnSkipLandmark || t === catalogMessages.ru.btnSkipLandmark;
}
