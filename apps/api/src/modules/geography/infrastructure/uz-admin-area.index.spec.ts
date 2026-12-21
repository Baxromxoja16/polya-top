import { GeoPoint } from '@polya/shared-kernel';
import { beforeAll, describe, expect, it } from 'vitest';
import { UzAdminAreaIndex } from './uz-admin-area.index.js';

/** Haqiqiy chegaralar (apps/api/data/uz-admin-areas.json) bo'yicha */
describe('UzAdminAreaIndex (bundled OSM boundaries)', () => {
  let index: UzAdminAreaIndex;
  beforeAll(() => {
    index = UzAdminAreaIndex.fromBundledFile();
  });

  const where = (lat: number, lng: number) => {
    const hit = index.locate(GeoPoint.of(lat, lng));
    return hit ? `${hit.region.name.uz} → ${hit.district?.name.uz ?? '—'}` : null;
  };

  it.each([
    ['Olmaliq', 40.8447, 69.5983, 'Toshkent viloyati → Olmaliq shahri'],
    ['Piskent', 40.8975, 69.3506, 'Toshkent viloyati → Piskent tumani'],
    ['Chirchiq', 41.4689, 69.5822, 'Toshkent viloyati → Chirchiq shahri'],
    ['Samarqand, Registon', 39.6547, 66.9758, 'Samarqand viloyati → Samarqand shahri'],
    ['Nukus', 42.46, 59.61, "Qoraqalpog'iston Respublikasi → Nukus shahri"],
    ["Farg'ona", 40.3864, 71.7864, "Farg'ona viloyati → Farg'ona shahri"],
    ['Andijon', 40.7821, 72.3442, 'Andijon viloyati → Andijon shahri'],
  ])('%s', (_label, lat, lng, expected) => {
    expect(where(lat, lng)).toBe(expected);
  });

  it('Toshkent shahri is a single city inside Toshkent viloyati — its districts are not used', () => {
    expect(where(41.3111, 69.2797)).toBe('Toshkent viloyati → Toshkent shahri'); // Amir Temur
    expect(where(41.2756, 69.2034)).toBe('Toshkent viloyati → Toshkent shahri'); // Chilonzor
  });

  it('a city inside its tuman wins over the tuman (smaller area)', () => {
    expect(where(41.55, 60.6333)).toBe('Xorazm viloyati → Urganch shahri');
  });

  it('cities without an OSM boundary resolve via their centre (Namangan, Jizzax)', () => {
    expect(where(41.0011, 71.6726)).toBe('Namangan viloyati → Namangan shahri');
    expect(where(40.1158, 67.8422)).toBe('Jizzax viloyati → Jizzax shahri');
  });

  it('returns stable external refs', () => {
    const a = index.locate(GeoPoint.of(40.8447, 69.5983));
    const b = index.locate(GeoPoint.of(40.85, 69.6));
    expect(a?.region.ref).toMatch(/^osm:r\d+$/);
    expect(a?.district?.ref).toBe(b?.district?.ref);
    expect(a?.district?.kind).toBe('CITY');
  });

  describe('findByName (legacy admin-created cities)', () => {
    const named = (n: string) => {
      const hit = index.findByName(n);
      return hit ? `${hit.region.name.uz} → ${hit.district?.name.uz ?? '—'}` : null;
    };
    it.each([
      ['Olmaliq', 'Toshkent viloyati → Olmaliq shahri'],
      ['Алмалык', 'Toshkent viloyati → Olmaliq shahri'],
      ['Olmaliq sh.', 'Toshkent viloyati → Olmaliq shahri'],
      ['г. Чирчик', 'Toshkent viloyati → Chirchiq shahri'],
      ['Toshkent', 'Toshkent viloyati → Toshkent shahri'],
      ['Ташкент', 'Toshkent viloyati → Toshkent shahri'],
      ['Angren', 'Toshkent viloyati → Angren shahri'],
      ['Piskent', 'Toshkent viloyati → Piskent tumani'],
      ['Namangan', 'Namangan viloyati → Namangan shahri'],
      ['Buxoro', 'Buxoro viloyati → Buxoro shahri'],
      ['Samarqand viloyati', 'Samarqand viloyati → —'],
    ])('%s', (name, expected) => {
      expect(named(name)).toBe(expected);
    });
    it('unknown names are not guessed', () => {
      expect(named('Xyzabad')).toBeNull();
      expect(named('')).toBeNull();
    });
  });

  it('points outside Uzbekistan are not covered', () => {
    expect(where(43.24, 76.9)).toBeNull(); // Olmaota
    expect(where(41.7151, 44.8271)).toBeNull(); // Tbilisi
    expect(where(55.7558, 37.6173)).toBeNull(); // Moskva
  });

  it('is fast enough to call inline in a request', () => {
    const started = performance.now();
    for (let i = 0; i < 200; i++)
      index.locate(GeoPoint.of(40 + (i % 20) * 0.1, 64 + (i % 30) * 0.2));
    expect((performance.now() - started) / 200).toBeLessThan(5);
  });
});
