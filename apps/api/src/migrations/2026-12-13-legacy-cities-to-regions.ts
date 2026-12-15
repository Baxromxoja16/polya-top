import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Clock, type GeoJsonPoint, GeoPoint, type LocalizedText } from '@polya/shared-kernel';
import { type Connection, Types } from 'mongoose';
import {
  type AdminAreaHit,
  LocationPlacementService,
  type Placement,
} from '../modules/geography/index.js';
import type { Migration } from './migration.js';

interface LegacyCity {
  _id: Types.ObjectId;
  slug: string;
  name: LocalizedText;
  center: GeoJsonPoint | null;
}

interface VenueRow {
  _id: Types.ObjectId;
  location: GeoJsonPoint | null;
}

/** Qaysi yo'l bilan aniqlandi — hisobotda ko'rinadi */
type Basis = 'VENUE_LOCATIONS' | 'CITY_CENTER' | 'NAME';

/**
 * Admin qo'lda qo'shgan eski shaharlarni ("Olmaliq") yangi modelga o'tkazadi:
 * viloyat (City) → shahar/tuman (District).
 *
 * Har bir eski shahar uchun nishon hudud:
 *   1) stadionlari lokatsiyalarining ko'pchiligi tushgan hudud, bo'lmasa
 *   2) admin belgilagan shahar markazi, bo'lmasa
 *   3) nomi ("Olmaliq" → Olmaliq shahri; noaniq nomlar taxmin qilinmaydi).
 * Aniqlanmasa — tegilmaydi, hisobotga "skipped" bo'lib tushadi (admin qo'lda hal qiladi).
 *
 * Ko'chiriladi (bitta tranzaksiyada): stadionlar (lokatsiyasi borlari — har biri o'z lokatsiyasi
 * bo'yicha), o'yinchilar, orientirlar, sbor e'lonlari va obunalari, marketing yozuvlari.
 * Eski shahar o'chirilmaydi: nofaol qilinadi va `migratedTo` bilan belgilanadi.
 */
@Injectable()
export class LegacyCitiesToRegionsMigration implements Migration {
  readonly id = '2026-12-13-legacy-cities-to-regions';
  readonly #logger = new Logger(LegacyCitiesToRegionsMigration.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly placement: LocationPlacementService,
    private readonly clock: Clock,
  ) {}

  async up(): Promise<Record<string, unknown>> {
    const legacy = await this.connection
      .collection<LegacyCity>('cities')
      .find({
        $or: [{ externalRef: null }, { externalRef: { $exists: false } }],
        migratedTo: { $exists: false },
      })
      .toArray();

    const migrated: Record<string, unknown>[] = [];
    const skipped: Record<string, unknown>[] = [];
    for (const city of legacy) {
      const outcome = await this.migrateCity(city);
      if ('skipped' in outcome) skipped.push(outcome.skipped);
      else migrated.push(outcome.migrated);
    }
    if (skipped.length)
      this.#logger.warn({ skipped }, 'legacy cities left as is — resolve them manually');
    return { legacyCities: legacy.length, migrated, skipped };
  }

  private async migrateCity(
    city: LegacyCity,
  ): Promise<{ migrated: Record<string, unknown> } | { skipped: Record<string, unknown> }> {
    const venues = await this.connection
      .collection<VenueRow>('venues')
      .find({ cityId: city._id }, { projection: { location: 1 } })
      .toArray();

    // Lokatsiyasi bor har bir stadion — o'z hududiga
    const venueHits = new Map<string, AdminAreaHit>();
    for (const v of venues) {
      const hit = v.location ? this.placement.locate(GeoPoint.fromGeoJson(v.location)) : null;
      if (hit) venueHits.set(v._id.toHexString(), hit);
    }

    const resolved = this.resolveTarget(city, [...venueHits.values()]);
    if (!resolved) {
      return {
        skipped: {
          city: city.name.uz,
          slug: city.slug,
          venues: venues.length,
          reason: 'UNRESOLVED',
        },
      };
    }
    const target = await this.placement.ensureArea(resolved.hit);
    const venuePlacements = new Map<string, Placement>();
    for (const [venueId, hit] of venueHits) {
      venuePlacements.set(venueId, await this.placement.ensureArea(hit));
    }

    const counts = await this.moveReferences(city, target, venues, venuePlacements);
    return {
      migrated: {
        city: city.name.uz,
        slug: city.slug,
        to: [target.cityName.uz, target.districtName?.uz].filter(Boolean).join(' · '),
        basis: resolved.basis,
        ...counts,
      },
    };
  }

  private resolveTarget(
    city: LegacyCity,
    venueHits: AdminAreaHit[],
  ): { hit: AdminAreaHit; basis: Basis } | null {
    const byVotes = majority(venueHits);
    if (byVotes) return { hit: byVotes, basis: 'VENUE_LOCATIONS' };
    const byCenter = city.center ? this.placement.locate(GeoPoint.fromGeoJson(city.center)) : null;
    if (byCenter) return { hit: byCenter, basis: 'CITY_CENTER' };
    const byName = this.placement.findByName(city.name);
    if (byName) return { hit: byName, basis: 'NAME' };
    return null;
  }

  private async moveReferences(
    city: LegacyCity,
    target: Placement,
    venues: VenueRow[],
    venuePlacements: Map<string, Placement>,
  ): Promise<Record<string, number>> {
    const from = city._id;
    const fromHex = from.toHexString();
    const toOid = new Types.ObjectId(target.cityId);
    const to = target.cityId as string;
    const now = this.clock.now();
    const db = this.connection;
    const session = await db.startSession();
    try {
      let counts: Record<string, number> = {};
      await session.withTransaction(async () => {
        counts = {};
        const opts = { session };
        // Versiyali hujjatlar: `version` oshiriladi — eski nusxa bilan saqlash to'qnashuvga uchraydi
        const bump = { $inc: { version: 1 } };
        if (venues.length) {
          const res = await db.collection('venues').bulkWrite(
            venues.map((v) => {
              const p = venuePlacements.get(v._id.toHexString()) ?? target;
              return {
                updateOne: {
                  filter: { _id: v._id, cityId: from },
                  update: {
                    $set: {
                      cityId: new Types.ObjectId(p.cityId),
                      districtId: p.districtId ? new Types.ObjectId(p.districtId) : null,
                      updatedAt: now,
                    },
                    ...bump,
                  },
                },
              };
            }),
            opts,
          );
          counts.venues = res.modifiedCount;
        }
        const many = async (name: string, filter: object, set: object, versioned: boolean) =>
          (
            await db
              .collection(name)
              .updateMany(filter, versioned ? { $set: set, ...bump } : { $set: set }, opts)
          ).modifiedCount;

        counts.users = await many('users', { cityId: fromHex }, { cityId: to }, true);
        counts.landmarks = await many('landmarks', { cityId: from }, { cityId: toOid }, true);
        counts.lineups = await many('lineups', { cityId: from }, { cityId: toOid }, true);
        counts.lineupAlerts = await many(
          'lineup_alerts',
          { cityId: from },
          { cityId: toOid },
          false,
        );
        counts.campaigns = await many('campaigns', { cityId: fromHex }, { cityId: to }, true);
        counts.announcements = await many(
          'venue_announcements',
          { cityId: fromHex },
          { cityId: to },
          false,
        );
        counts.promotions = await many('promotions', { cityId: fromHex }, { cityId: to }, false);
        await db
          .collection('cities')
          .updateOne(
            { _id: from },
            { $set: { isActive: false, migratedTo: toOid, updatedAt: now }, ...bump },
            opts,
          );
      });
      return counts;
    } finally {
      await session.endSession();
    }
  }
}

/** Eng ko'p uchragan hudud (viloyat + shahar/tuman); teng bo'lsa — birinchisi */
function majority(hits: AdminAreaHit[]): AdminAreaHit | null {
  const tally = new Map<string, { hit: AdminAreaHit; n: number }>();
  for (const hit of hits) {
    const key = `${hit.region.ref}|${hit.district?.ref ?? ''}`;
    const row = tally.get(key) ?? { hit, n: 0 };
    row.n++;
    tally.set(key, row);
  }
  let best: { hit: AdminAreaHit; n: number } | null = null;
  for (const row of tally.values()) if (!best || row.n > best.n) best = row;
  return best?.hit ?? null;
}
