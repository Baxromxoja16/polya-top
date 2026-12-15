import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Clock } from '@polya/shared-kernel';
import { type Connection, Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LegacyCitiesToRegionsMigration } from '../../src/migrations/2026-12-13-legacy-cities-to-regions.js';
import type { Migration } from '../../src/migrations/migration.js';
import { MigrationRunner } from '../../src/migrations/migration-runner.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const oid = () => new Types.ObjectId();
const point = (lat: number, lng: number) => ({ type: 'Point', coordinates: [lng, lat] });
const OLMALIQ = point(40.8447, 69.5983);
const PISKENT = point(40.8975, 69.3506);
const SAMARQAND = point(39.6547, 66.9758);

/** Admin qo'lda qo'shgan eski shahar (externalRef yo'q) — prod'dagi holat */
const legacyCity = (uz: string, ru: string, center: object | null = null) => ({
  _id: oid(),
  slug: uz.toLowerCase(),
  name: { uz, ru },
  timezone: 'Asia/Tashkent',
  center,
  isActive: true,
  order: 0,
  districts: [{ _id: oid(), name: { uz: '5-mikrorayon', ru: '5-микрорайон' }, isActive: true }],
  createdAt: new Date(),
  updatedAt: new Date(),
  version: 1,
});

const venue = (
  cityId: Types.ObjectId,
  name: string,
  location: object | null,
  districtId: Types.ObjectId | null = null,
) => ({
  _id: oid(),
  ownerId: oid().toHexString(),
  slug: name.toLowerCase().replace(/\s+/g, '-'),
  name,
  landmarkText: 'Eski orientir matni',
  cityId,
  districtId,
  location,
  status: 'APPROVED',
  version: 3,
});

describe('Migration: legacy admin cities → region/district (e2e)', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let db: Connection;
  const olmaliq = legacyCity('Olmaliq', 'Алмалык');
  const samarqand = legacyCity('Samarqand', 'Самарканд', SAMARQAND);
  const unknown = legacyCity('Xyzabad', 'Хызабад');
  const inOlmaliq = venue(olmaliq._id, 'Olmaliq Arena', OLMALIQ, olmaliq.districts[0]?._id);
  const noLocation = venue(olmaliq._id, 'Metallurg', null);
  const inPiskent = venue(olmaliq._id, 'Piskent Stadium', PISKENT);
  const player = { _id: oid(), telegramId: 1, cityId: olmaliq._id.toHexString(), version: 1 };
  const lost = { _id: oid(), telegramId: 2, cityId: unknown._id.toHexString(), version: 1 };

  beforeAll(async () => {
    infra = await startInfra();
    app = await createTestApp({ MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl });
    db = app.get<Connection>(getConnectionToken());
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('runs automatically on startup and is recorded once', async () => {
    const doc = await db.collection('schema_migrations').findOne({
      _id: '2026-12-13-legacy-cities-to-regions' as unknown as Types.ObjectId,
    });
    expect(doc).toMatchObject({ status: 'done', result: { legacyCities: 0 } });
  });

  it('moves every reference of a legacy city into the new region/district', async () => {
    await db.collection('cities').insertMany([olmaliq, samarqand, unknown]);
    await db.collection('venues').insertMany([inOlmaliq, noLocation, inPiskent]);
    await db.collection('users').insertMany([player, lost]);
    await db.collection('landmarks').insertOne({ _id: oid(), cityId: olmaliq._id, version: 1 });
    await db
      .collection('lineup_alerts')
      .insertOne({ _id: oid(), cityId: olmaliq._id, enabled: true });
    await db.collection('promotions').insertOne({ _id: oid(), cityId: olmaliq._id.toHexString() });

    const result = await app.get(LegacyCitiesToRegionsMigration).up();
    expect(result).toMatchObject({
      legacyCities: 3,
      migrated: [
        {
          city: 'Olmaliq',
          to: 'Toshkent viloyati · Olmaliq shahri',
          basis: 'VENUE_LOCATIONS',
          venues: 3,
          users: 1,
          landmarks: 1,
          lineupAlerts: 1,
          promotions: 1,
        },
        { city: 'Samarqand', to: 'Samarqand viloyati · Samarqand shahri', basis: 'CITY_CENTER' },
      ],
      skipped: [{ city: 'Xyzabad', reason: 'UNRESOLVED' }],
    });

    const region = await db.collection('cities').findOne({ slug: 'toshkent-viloyati' });
    const districtId = (uz: string) =>
      region?.districts.find((d: { name: { uz: string } }) => d.name.uz === uz)?._id;
    const v = async (id: Types.ObjectId) => db.collection('venues').findOne({ _id: id });

    // Lokatsiyasi bor stadion — o'z lokatsiyasi bo'yicha; eski "5-mikrorayon" hududi tashlanadi
    expect(await v(inOlmaliq._id)).toMatchObject({
      cityId: region?._id,
      districtId: districtId('Olmaliq shahri'),
      version: 4,
    });
    expect(await v(inPiskent._id)).toMatchObject({ districtId: districtId('Piskent tumani') });
    // Lokatsiyasiz — eski shahar nishoniga
    expect(await v(noLocation._id)).toMatchObject({
      cityId: region?._id,
      districtId: districtId('Olmaliq shahri'),
    });
    expect((await db.collection('users').findOne({ _id: player._id }))?.cityId).toBe(
      region?._id.toHexString(),
    );
    // Eski shahar o'chirilmaydi — nofaol va qayerga ko'chgani yozilgan
    expect(await db.collection('cities').findOne({ _id: olmaliq._id })).toMatchObject({
      isActive: false,
      migratedTo: region?._id,
    });
    // Aniqlanmagani tegilmaydi
    expect(await db.collection('cities').findOne({ _id: unknown._id })).toMatchObject({
      isActive: true,
    });
    expect((await db.collection('users').findOne({ _id: lost._id }))?.cityId).toBe(
      unknown._id.toHexString(),
    );
  });

  it('is idempotent: a second run changes nothing', async () => {
    const before = await db.collection('venues').find().sort({ _id: 1 }).toArray();
    const result = await app.get(LegacyCitiesToRegionsMigration).up();
    expect(result).toMatchObject({ legacyCities: 1, migrated: [] });
    expect(await db.collection('venues').find().sort({ _id: 1 }).toArray()).toEqual(before);
    expect(await db.collection('cities').countDocuments({ externalRef: { $type: 'string' } })).toBe(
      2,
    );
  });

  describe('MigrationRunner', () => {
    const runner = (migration: Migration) => new MigrationRunner(db, [migration], app.get(Clock));
    const counting = (id: string) => {
      const m = { id, runs: 0, up: async () => ({ runs: ++m.runs }) };
      return m;
    };

    it('runs a migration only once across restarts', async () => {
      const m = counting('test-once');
      await runner(m).onApplicationBootstrap();
      await runner(m).onApplicationBootstrap();
      expect(m.runs).toBe(1);
    });

    it('a fresh lock held by another instance is respected; a stale one is taken over', async () => {
      const col = db.collection('schema_migrations');
      const m = counting('test-lock');
      await col.insertOne({ _id: m.id as never, status: 'running', startedAt: new Date() });
      await runner(m).onApplicationBootstrap();
      expect(m.runs).toBe(0);
      await col.updateOne({ _id: m.id as never }, { $set: { startedAt: new Date(0) } });
      await runner(m).onApplicationBootstrap();
      expect(m.runs).toBe(1);
      expect((await col.findOne({ _id: m.id as never }))?.status).toBe('done');
    });

    it('a failing migration stops startup and is retried on the next start', async () => {
      let fail = true;
      const m: Migration = {
        id: 'test-retry',
        up: async () => {
          if (fail) throw new Error('boom');
          return {};
        },
      };
      await expect(runner(m).onApplicationBootstrap()).rejects.toThrow('boom');
      const col = db.collection('schema_migrations');
      expect((await col.findOne({ _id: m.id as never }))?.status).toBe('failed');
      fail = false;
      await runner(m).onApplicationBootstrap();
      expect((await col.findOne({ _id: m.id as never }))?.status).toBe('done');
    });
  });
});
