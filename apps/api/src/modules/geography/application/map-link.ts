import { Injectable, Logger } from '@nestjs/common';
import { GeoPoint } from '@polya/shared-kernel';

/**
 * Egasi stadion nuqtasini xarita havolasi yoki koordinata matni bilan yuborishi mumkin:
 *  - Google Maps: `…/@41.31,69.24,17z`, `…!3d41.31!4d69.24`, `?q=41.31,69.24`, `maps.app.goo.gl/…`
 *  - Yandex Maps: `?ll=69.24,41.31`, `pt=…`, `whatshere[point]=…` (tartib: uzunlik, kenglik), `/maps/-/…`
 *  - 2GIS: `…/69.24,41.31`, `?m=69.24,41.31/16`, `go.2gis.com/…`
 *  - Matn: `41.311081, 69.240562`
 * Qisqa havolalar redirect orqali ochiladi (faqat shu xarita xostlariga, https, bir necha qadam).
 */
export type MapLinkRead =
  /** Havola/koordinata emas */
  | { kind: 'none' }
  /** Xarita havolasi, lekin undan nuqtani o'qib bo'lmadi */
  | { kind: 'unreadable' }
  | { kind: 'point'; point: GeoPoint };

/** Bitta HTTP qadam: `Location` sarlavhasi (redirect bo'lmasa — null). Infratuzilma amalga oshiradi. */
export abstract class RedirectProbe {
  abstract location(url: URL): Promise<string | null>;
}

const MAX_HOPS = 5;
/** Havolalarda koordinata doim kasr — "Chilonzor 9, 12" kabi matn nuqta deb olinmaydi */
const NUM = String.raw`-?\d{1,3}\.\d+`;
const PAIR = new RegExp(String.raw`(${NUM})\s*,\s*\+?\s*(${NUM})`);
const PLAIN_COORDS = /^\s*(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})\s*$/;
const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/i;

type Provider = 'google' | 'yandex' | '2gis';

function providerOf(host: string): Provider | null {
  const h = host.toLowerCase();
  if (/^(?:www\.|maps\.|consent\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(h)) return 'google';
  if (/^(?:maps\.app\.)?goo\.gl$/.test(h)) return 'google';
  if (/^(?:www\.|maps\.)?yandex\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(h)) return 'yandex';
  if (/^(?:www\.|go\.)?2gis\.[a-z]{2,3}$/.test(h)) return '2gis';
  return null;
}

function isShortLink(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  if (h === 'maps.app.goo.gl' || h === 'goo.gl' || h === 'go.2gis.com') return true;
  return providerOf(h) === 'yandex' && /^\/(?:maps\/)?-\//.test(url.pathname);
}

function point(lat: number, lng: number): GeoPoint | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  try {
    return GeoPoint.of(lat, lng);
  } catch {
    return null;
  }
}

/** "a,b" → [a, b] */
function pairOf(value: string | null | undefined): [number, number] | null {
  if (!value) return null;
  const m = PAIR.exec(value);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** To'liq (qisqa bo'lmagan) havoladan nuqta. Xarita havolasi bo'lmasa — undefined. */
export function pointFromMapUrl(url: URL): GeoPoint | null | undefined {
  const provider = providerOf(url.hostname);
  if (!provider) return undefined;
  const q = url.searchParams;
  const path = decode(url.pathname);
  const full = decode(url.href);

  if (provider === 'google') {
    // Rozilik sahifasi: haqiqiy havola `continue` ichida
    const cont = q.get('continue');
    if (url.hostname.startsWith('consent.') && cont) {
      try {
        return pointFromMapUrl(new URL(cont)) ?? null;
      } catch {
        return null;
      }
    }
    // !3d…!4d… — joyning o'zi (@… esa kamera markazi bo'lishi mumkin)
    const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(full);
    if (pin) return point(Number(pin[1]), Number(pin[2]));
    for (const key of ['q', 'query', 'll', 'destination', 'daddr', 'center']) {
      const p = pairOf(q.get(key));
      if (p) return point(p[0], p[1]);
    }
    const at = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(path);
    if (at) return point(Number(at[1]), Number(at[2]));
    const inPath = /\/(?:search|place|dir)\/(-?\d+\.\d+)\s*,\s*\+?\s*(-?\d+\.\d+)/.exec(path);
    if (inPath) return point(Number(inPath[1]), Number(inPath[2]));
    return null;
  }

  if (provider === 'yandex') {
    // Yandex: uzunlik, kenglik
    const pt = q.get('pt')?.split('~')[0];
    for (const value of [q.get('whatshere[point]'), pt, q.get('ll')]) {
      const p = pairOf(value);
      if (p) return point(p[1], p[0]);
    }
    return null;
  }

  // 2GIS: uzunlik, kenglik
  const m = pairOf(q.get('m')?.split('/')[0]);
  if (m) return point(m[1], m[0]);
  const tail = /\/(-?\d+\.\d+),(-?\d+\.\d+)(?:\/|$)/.exec(path);
  if (tail) return point(Number(tail[2]), Number(tail[1]));
  return null;
}

@Injectable()
export class MapLinkReader {
  readonly #log = new Logger('MapLinkReader');

  constructor(private readonly probe: RedirectProbe) {}

  /** Matnda xarita havolasi yoki (allowPlain bo'lsa) "kenglik, uzunlik" bormi — tarmoqsiz tekshiruv */
  static looksLikeLocation(text: string, allowPlain: boolean): boolean {
    if (allowPlain && PLAIN_COORDS.test(text)) return true;
    const url = urlIn(text);
    return url !== null && providerOf(url.hostname) !== null;
  }

  async read(text: string, opts: { allowPlain: boolean }): Promise<MapLinkRead> {
    if (opts.allowPlain) {
      const plain = PLAIN_COORDS.exec(text);
      if (plain) {
        const p = point(Number(plain[1]), Number(plain[2]));
        return p ? { kind: 'point', point: p } : { kind: 'unreadable' };
      }
    }
    let url = urlIn(text);
    if (!url || !providerOf(url.hostname)) return { kind: 'none' };

    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      if (!isShortLink(url)) {
        // To'liq havola: nuqta bo'lmasa — sahifaning o'zi (HTML), redirect yo'q
        const p = pointFromMapUrl(url);
        return p ? { kind: 'point', point: p } : { kind: 'unreadable' };
      }
      const next = await this.hop(url);
      if (!next) return { kind: 'unreadable' };
      url = next;
    }
    return { kind: 'unreadable' };
  }

  /** Bitta redirect: faqat https va faqat xarita xostlariga (SSRF himoyasi) */
  private async hop(url: URL): Promise<URL | null> {
    if (url.protocol !== 'https:') return null;
    try {
      const location = await this.probe.location(url);
      if (!location) return null;
      const next = new URL(location, url);
      if (next.protocol !== 'https:' || !providerOf(next.hostname)) return null;
      return next;
    } catch (error) {
      this.#log.warn({ host: url.hostname, error: String(error) }, 'geo.map-link.redirect-failed');
      return null;
    }
  }
}

function urlIn(text: string): URL | null {
  const raw = URL_IN_TEXT.exec(text)?.[0]?.replace(/[).,!?]+$/, '');
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}
