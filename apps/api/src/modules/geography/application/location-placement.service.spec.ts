import {
  ConcurrencyConflictError,
  FixedClock,
  GeoPoint,
  localizedText,
  ObjectIdGenerator,
} from '@polya/shared-kernel';
import { describe, expect, it } from 'vitest';
import { type AdminAreaHit, AdminAreaIndex } from '../domain/admin-area.js';
import { City, type CityId, type DistrictId } from '../domain/city.js';
import { CityRefTakenError, CityRepository } from '../domain/repositories.js';
import { LocationPlacementService } from './location-placement.service.js';

const TOSHKENT_VIL = {
  ref: 'osm:r196251',
  name: localizedText({ uz: 'Toshkent viloyati', ru: 'Ташкентская область' }),
};
const OLMALIQ = {
  ref: 'osm:r7726941',
  name: localizedText({ uz: 'Olmaliq shahri', ru: 'Алмалык' }),
  kind: 'CITY' as const,
};
const PISKENT = {
  ref: 'osm:r1',
  name: localizedText({ uz: 'Piskent tumani', ru: 'Пскентский район' }),
  kind: 'DISTRICT' as const,
};

class FakeIndex extends AdminAreaIndex {
  constructor(private readonly hit: AdminAreaHit | null) {
    super();
  }
  locate(): AdminAreaHit | null {
    return this.hit;
  }
  findByName(): AdminAreaHit | null {
    return this.hit;
  }
}

/** Mongo kabi: saqlashda versiyani tekshiradi, nusxa qaytaradi */
class MemoryCities extends CityRepository {
  readonly rows = new Map<string, { city: City; version: number }>();
  /** Keyingi save'dan oldin "boshqa jarayon" ishlashini taqlid qilish */
  beforeSave: (() => Promise<void>) | null = null;

  private copy(city: City): City {
    return City.reconstitute(
      city.id,
      {
        slug: city.slug,
        name: city.name,
        externalRef: city.externalRef,
        timezone: city.timezone,
        center: city.center,
        isActive: city.isActive,
        order: city.order,
        districts: [...city.districts],
        createdAt: city.createdAt,
        updatedAt: city.updatedAt,
      },
      this.rows.get(city.id)?.version ?? city.version,
    );
  }
  async findById(id: CityId) {
    const row = this.rows.get(id);
    return row ? this.copy(row.city) : null;
  }
  async findBySlug(slug: string) {
    const row = [...this.rows.values()].find((r) => r.city.slug === slug);
    return row ? this.copy(row.city) : null;
  }
  async findByExternalRef(ref: string) {
    const row = [...this.rows.values()].find((r) => r.city.externalRef === ref);
    return row ? this.copy(row.city) : null;
  }
  async list() {
    return [...this.rows.values()].map((r) => this.copy(r.city));
  }
  async save(city: City) {
    const hook = this.beforeSave;
    this.beforeSave = null;
    if (hook) await hook();
    const current = this.rows.get(city.id);
    if (!current && city.externalRef) {
      if ([...this.rows.values()].some((r) => r.city.externalRef === city.externalRef))
        throw new CityRefTakenError('dup', {});
    }
    if (current && current.version !== city.version)
      throw new ConcurrencyConflictError('conflict', {});
    this.rows.set(city.id, { city: this.copy(city), version: (current?.version ?? 0) + 1 });
    city.markPersisted();
  }
}

const setup = (hit: AdminAreaHit | null) => {
  const cities = new MemoryCities();
  const service = new LocationPlacementService(
    new FakeIndex(hit),
    cities,
    new FixedClock(new Date('2026-12-12T10:00:00Z')),
    new ObjectIdGenerator(),
  );
  return { cities, service };
};
const point = GeoPoint.of(40.8447, 69.5983);

describe('LocationPlacementService', () => {
  it('creates the region (city) and the district on first use', async () => {
    const { cities, service } = setup({ region: TOSHKENT_VIL, district: OLMALIQ });
    const r = await service.place(point);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      cityName: TOSHKENT_VIL.name,
      districtName: OLMALIQ.name,
      cityIsActive: true,
    });
    const [city] = await cities.list();
    expect(city?.slug).toBe('toshkent-viloyati');
    expect(city?.externalRef).toBe(TOSHKENT_VIL.ref);
    expect(city?.districts.map((d) => d.externalRef)).toEqual([OLMALIQ.ref]);
  });

  it('is idempotent: the same area gets the same ids', async () => {
    const { cities, service } = setup({ region: TOSHKENT_VIL, district: OLMALIQ });
    const a = await service.place(point);
    const b = await service.place(point);
    expect(a).toEqual(b);
    expect(await cities.list()).toHaveLength(1);
  });

  it('adds a new district to an existing region (geography grows by itself)', async () => {
    const { cities, service } = setup({ region: TOSHKENT_VIL, district: OLMALIQ });
    await service.place(point);
    const other = new LocationPlacementService(
      new FakeIndex({ region: TOSHKENT_VIL, district: PISKENT }),
      cities,
      new FixedClock(new Date()),
      new ObjectIdGenerator(),
    );
    await other.place(point);
    const [city] = await cities.list();
    expect(city?.districts.map((d) => d.name.uz)).toEqual(['Olmaliq shahri', 'Piskent tumani']);
  });

  it('reuses a district an admin added by hand with the same name', async () => {
    const { cities, service } = setup({ region: TOSHKENT_VIL, district: OLMALIQ });
    const city = City.create({
      id: 'a'.repeat(24) as CityId,
      slug: 'toshkent-viloyati',
      name: TOSHKENT_VIL.name,
      externalRef: TOSHKENT_VIL.ref,
      now: new Date(),
    });
    city.addDistrict({ id: 'b'.repeat(24) as DistrictId, name: OLMALIQ.name, now: new Date() });
    await cities.save(city);
    const r = await service.place(point);
    expect(r.ok && r.value.districtId).toBe('b'.repeat(24));
  });

  it('retries when another request created the same district concurrently', async () => {
    const { cities, service } = setup({ region: TOSHKENT_VIL, district: PISKENT });
    await service.place(point); // viloyat va Piskent bor
    const using = (district: AdminAreaHit['district']) =>
      new LocationPlacementService(
        new FakeIndex({ region: TOSHKENT_VIL, district }),
        cities,
        new FixedClock(new Date()),
        new ObjectIdGenerator(),
      );
    const rival = using(OLMALIQ);
    const mine = using({
      ref: 'osm:r2',
      name: localizedText({ uz: 'Bekobod tumani', ru: 'Бекабадский район' }),
      kind: 'DISTRICT',
    });
    // Bizning save'imizdan oldin boshqa so'rov shu viloyatga hudud qo'shib ulguradi → versiya to'qnashuvi
    cities.beforeSave = async () => {
      await rival.place(point);
    };
    const r = await mine.place(point);
    expect(r.ok).toBe(true);
    const [city] = await cities.list();
    expect(city?.districts.map((d) => d.name.uz).sort()).toEqual([
      'Bekobod tumani',
      'Olmaliq shahri',
      'Piskent tumani',
    ]);
  });

  it('keeps the region without a district when no boundary matched', async () => {
    const { service } = setup({ region: TOSHKENT_VIL, district: null });
    const r = await service.place(point);
    expect(r.ok && r.value.districtId).toBeNull();
  });

  it('rejects points outside coverage', async () => {
    const { cities, service } = setup(null);
    expect(await service.place(point)).toEqual({ ok: false, error: 'OUTSIDE_COVERAGE' });
    expect(await cities.list()).toHaveLength(0);
  });

  it('reports an inactive region (admin switched it off)', async () => {
    const { cities, service } = setup({ region: TOSHKENT_VIL, district: OLMALIQ });
    await service.place(point);
    const [city] = await cities.list();
    city?.setActive(false, new Date());
    if (city) await cities.save(city);
    const r = await service.place(point);
    expect(r.ok && r.value.cityIsActive).toBe(false);
  });
});
