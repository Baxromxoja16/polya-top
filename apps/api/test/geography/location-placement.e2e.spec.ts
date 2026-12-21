import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { GeoPoint, Money } from '@polya/shared-kernel';
import type { Connection } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../../src/modules/catalog/application/actor.js';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import {
  LocationOutsideCoverageError,
  VenueManagementService,
} from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { LocationPlacementService } from '../../src/modules/geography/index.js';
import { OpeningHours } from '../../src/modules/scheduling/index.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const TOSHKENT_VIL = [
  GeoPoint.of(40.8447, 69.5983), // Olmaliq shahri
  GeoPoint.of(40.8975, 69.3506), // Piskent tumani
  GeoPoint.of(41.4689, 69.5822), // Chirchiq shahri
  GeoPoint.of(41.3111, 69.2797), // Toshkent shahri
  GeoPoint.of(41.0167, 70.1436), // Angren shahri
];
const SAMARQAND = GeoPoint.of(39.6547, 66.9758);

/** Shahar (viloyat) va hudud (shahar/tuman) lokatsiyadan avtomatik — haqiqiy Mongo bilan */
describe('Location → region/district placement (e2e)', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let db: Connection;
  let placement: LocationPlacementService;
  const owner: Actor = {
    userId: 'b'.repeat(24),
    roles: ['PLAYER', 'OWNER'],
    phone: '+998901112233',
    cityId: null,
  };

  beforeAll(async () => {
    infra = await startInfra();
    app = await createTestApp({ MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl });
    db = app.get<Connection>(getConnectionToken());
    placement = app.get(LocationPlacementService);
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('concurrent first venues in a new region create ONE city with every district', async () => {
    const results = await Promise.all(TOSHKENT_VIL.map((p) => placement.place(p)));
    expect(results.every((r) => r.ok)).toBe(true);
    const cities = await db.collection('cities').find().toArray();
    expect(cities).toHaveLength(1);
    expect(cities[0]?.name.uz).toBe('Toshkent viloyati');
    expect(cities[0]?.districts.map((d: { name: { uz: string } }) => d.name.uz).sort()).toEqual([
      'Angren shahri',
      'Chirchiq shahri',
      'Olmaliq shahri',
      'Piskent tumani',
      'Toshkent shahri',
    ]);
    const cityIds = new Set(results.map((r) => r.ok && r.value.cityId));
    expect(cityIds.size).toBe(1);
  });

  it('the same place again reuses existing records', async () => {
    const a = await placement.place(TOSHKENT_VIL[0] as GeoPoint);
    const b = await placement.place(GeoPoint.of(40.85, 69.6));
    expect(a.ok && b.ok && a.value.districtId === b.value.districtId).toBe(true);
    expect(await db.collection('cities').countDocuments()).toBe(1);
  });

  it('a venue registered with a location needs no city in the owner profile', async () => {
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: owner,
      name: 'Samarqand Arena',
      landmarkText: 'Registon yonida, bozor orqasida',
      pin: { location: SAMARQAND, source: 'GPS', accuracyM: 12.4 },
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(200_000),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.area.city.uz).toBe('Samarqand viloyati');
    expect(r.value.area.district?.uz).toBe('Samarqand shahri');
    expect(r.value.venue.completeness()).toBe(50);
    const doc = await db.collection('venues').findOne({ name: 'Samarqand Arena' });
    expect(doc).toMatchObject({ locationSource: 'GPS', locationAccuracyM: 12 });
  });

  it('a skipped landmark falls back to the detected area name', async () => {
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: owner,
      name: 'Orientirsiz Arena',
      landmarkText: null,
      pin: { location: SAMARQAND, source: 'MAP' },
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(200_000),
    });
    expect(r.ok && r.value.venue.landmarkText).toBe('Samarqand shahri, Samarqand viloyati');
    expect(r.ok && r.value.venue.locationSource).toBe('MAP');
  });

  it('outside Uzbekistan the venue is refused and nothing is created', async () => {
    const before = await db.collection('cities').countDocuments();
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: owner,
      name: 'Almaty Arena',
      landmarkText: 'Qozog‘iston, Olmaota',
      pin: { location: GeoPoint.of(43.24, 76.9), source: 'MAP' },
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(200_000),
    });
    expect(r).toEqual({ ok: false, error: 'OUTSIDE_COVERAGE' });
    expect(await db.collection('cities').countDocuments()).toBe(before);
  });

  it('moving the pin to another region moves the venue there', async () => {
    const manage = app.get(VenueManagementService);
    const venue = await db.collection('venues').findOne({ name: 'Samarqand Arena' });
    const id = venue?._id.toHexString() as VenueId;
    await manage.edit(owner, id, { kind: 'location', value: TOSHKENT_VIL[2] as GeoPoint });
    const moved = await db.collection('venues').findOne({ _id: venue?._id });
    const toshkent = await db.collection('cities').findOne({ slug: 'toshkent-viloyati' });
    const chirchiq = toshkent?.districts.find(
      (d: { name: { uz: string } }) => d.name.uz === 'Chirchiq shahri',
    );
    expect(moved?.cityId).toEqual(toshkent?._id);
    expect(moved?.districtId).toEqual(chirchiq?._id);

    await expect(
      manage.edit(owner, id, { kind: 'location', value: GeoPoint.of(55.75, 37.61) }),
    ).rejects.toBeInstanceOf(LocationOutsideCoverageError);
    expect((await db.collection('venues').findOne({ _id: venue?._id }))?.cityId).toEqual(
      toshkent?._id,
    );
  });
});
