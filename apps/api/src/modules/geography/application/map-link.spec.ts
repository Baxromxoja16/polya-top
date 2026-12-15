import { describe, expect, it } from 'vitest';
import { MapLinkReader, RedirectProbe } from './map-link.js';

class FakeProbe extends RedirectProbe {
  readonly calls: string[] = [];
  constructor(private readonly redirects: Record<string, string> = {}) {
    super();
  }
  async location(url: URL): Promise<string | null> {
    this.calls.push(url.href);
    return this.redirects[url.href] ?? null;
  }
}

const reader = (redirects?: Record<string, string>) => {
  const probe = new FakeProbe(redirects);
  return { probe, links: new MapLinkReader(probe) };
};

async function pointOf(text: string, allowPlain = true) {
  const r = await reader().links.read(text, { allowPlain });
  return r.kind === 'point' ? [r.point.lat, r.point.lng] : r.kind;
}

describe('MapLinkReader', () => {
  it('reads Google Maps links (pin over camera centre)', async () => {
    expect(
      await pointOf(
        'https://www.google.com/maps/place/Bunyodkor/@41.30,69.20,15z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d41.3121!4d69.2245',
      ),
    ).toEqual([41.3121, 69.2245]);
    expect(await pointOf('https://www.google.com/maps/@41.3111,69.2797,17z')).toEqual([
      41.3111, 69.2797,
    ]);
    expect(await pointOf('https://maps.google.com/?q=40.8447,69.5983')).toEqual([40.8447, 69.5983]);
    expect(await pointOf('https://www.google.com/maps/search/40.8447,+69.5983?entry=tts')).toEqual([
      40.8447, 69.5983,
    ]);
  });

  it('reads Yandex (lng,lat order) and 2GIS links', async () => {
    expect(
      await pointOf('https://yandex.uz/maps/10335/tashkent/?ll=69.279737%2C41.311151&z=16'),
    ).toEqual([41.311151, 69.279737]);
    expect(
      await pointOf(
        'https://yandex.uz/maps/?ll=69.20%2C41.30&mode=whatshere&whatshere%5Bpoint%5D=69.2245%2C41.3121&z=17',
      ),
    ).toEqual([41.3121, 69.2245]);
    expect(await pointOf('https://yandex.ru/maps/?pt=69.2245,41.3121,pm2rdm~70.1,40.1')).toEqual([
      41.3121, 69.2245,
    ]);
    expect(await pointOf('https://2gis.uz/tashkent/geo/70000001/69.2245,41.3121')).toEqual([
      41.3121, 69.2245,
    ]);
    expect(await pointOf('https://2gis.uz/tashkent?m=69.2245%2C41.3121%2F16')).toEqual([
      41.3121, 69.2245,
    ]);
  });

  it('accepts plain coordinates only where allowed', async () => {
    expect(await pointOf('41.311081, 69.240562')).toEqual([41.311081, 69.240562]);
    expect(await pointOf('41.311081 69.240562')).toEqual([41.311081, 69.240562]);
    expect(await pointOf('41.311081, 69.240562', false)).toBe('none');
    // narx yoki orientir matni koordinata emas
    expect(await pointOf('150.000')).toBe('none');
    expect(await pointOf('Chilonzor 9, 12-uy')).toBe('none');
  });

  it('follows short links through allowed map hosts only', async () => {
    const { probe, links } = reader({
      'https://maps.app.goo.gl/AbC123':
        'https://www.google.com/maps/place/Stadion/@41.30,69.20,17z/data=!3d41.3121!4d69.2245',
    });
    const r = await links.read('Mana: https://maps.app.goo.gl/AbC123 ', { allowPlain: false });
    expect(r.kind === 'point' && [r.point.lat, r.point.lng]).toEqual([41.3121, 69.2245]);
    expect(probe.calls).toEqual(['https://maps.app.goo.gl/AbC123']);

    const consent = reader({
      'https://maps.app.goo.gl/X': `https://consent.google.com/m?continue=${encodeURIComponent('https://www.google.com/maps/@40.1,71.7,15z')}`,
    });
    const c = await consent.links.read('https://maps.app.goo.gl/X', { allowPlain: false });
    expect(c.kind === 'point' && [c.point.lat, c.point.lng]).toEqual([40.1, 71.7]);

    const yandex = reader({
      'https://yandex.uz/maps/-/CDabc': 'https://yandex.uz/maps/?ll=69.2245%2C41.3121&z=16',
    });
    const y = await yandex.links.read('https://yandex.uz/maps/-/CDabc', { allowPlain: false });
    expect(y.kind === 'point' && y.point.lat).toBe(41.3121);
  });

  it('never follows a redirect to a foreign host (SSRF)', async () => {
    const { probe, links } = reader({
      'https://maps.app.goo.gl/evil': 'http://169.254.169.254/latest/meta-data',
      'https://go.2gis.com/x': 'https://evil.example/maps?ll=69.2,41.3',
    });
    expect(await links.read('https://maps.app.goo.gl/evil', { allowPlain: false })).toEqual({
      kind: 'unreadable',
    });
    expect(await links.read('https://go.2gis.com/x', { allowPlain: false })).toEqual({
      kind: 'unreadable',
    });
    // Begona xost umuman so'ralmaydi
    expect(await links.read('https://evil.example/?q=41.3,69.2', { allowPlain: false })).toEqual({
      kind: 'none',
    });
    expect(probe.calls).toEqual(['https://maps.app.goo.gl/evil', 'https://go.2gis.com/x']);
  });

  it('a map link without coordinates is unreadable', async () => {
    expect(await pointOf('https://www.google.com/maps/place/Bunyodkor+Stadium')).toBe('unreadable');
    expect(await pointOf('https://maps.app.goo.gl/NoRedirect')).toBe('unreadable');
  });

  it('looksLikeLocation is a cheap offline check', () => {
    expect(MapLinkReader.looksLikeLocation('https://maps.app.goo.gl/x', false)).toBe(true);
    expect(MapLinkReader.looksLikeLocation('41.31, 69.24', false)).toBe(false);
    expect(MapLinkReader.looksLikeLocation('41.31, 69.24', true)).toBe(false);
    expect(MapLinkReader.looksLikeLocation('41.311, 69.240', true)).toBe(true);
    expect(MapLinkReader.looksLikeLocation('https://instagram.com/stadion', true)).toBe(false);
  });
});
