import { Injectable } from '@nestjs/common';
import { RedirectProbe } from '../application/map-link.js';

const TIMEOUT_MS = 4_000;

/** Qisqa xarita havolasining keyingi manzili: redirect'ga ergashmaydi, tanani o'qimaydi. */
@Injectable()
export class FetchRedirectProbe extends RedirectProbe {
  async location(url: URL): Promise<string | null> {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; PolyaBot/1.0)', accept: 'text/html' },
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.status < 300 || res.status >= 400) return null;
    return res.headers.get('location');
  }
}
