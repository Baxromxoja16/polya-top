import { readFileSync } from 'node:fs';
import { GeoPoint, type LocalizedText, normalizeSearchText } from '@polya/shared-kernel';
import {
  type AdminAreaHit,
  AdminAreaIndex,
  type AdminAreaKind,
  areaNameKey,
  type BBox,
  bboxOf,
  distanceToPolygonsMeters,
  inBBox,
  type PolygonCoords,
  type Position,
  pointInPolygons,
  polygonsArea,
} from '../domain/admin-area.js';

/** `scripts/geo/build-uz-admin-areas.mjs` natijasi */
export interface AdminAreasData {
  regions: { ref: string; name: LocalizedText; polygons: PolygonCoords[] }[];
  districts: {
    ref: string;
    regionRef: string;
    kind: AdminAreaKind;
    name: LocalizedText;
    polygons: PolygonCoords[];
  }[];
  /** OSM'da chegarasi yo'q shaharlar markazi (Namangan, Jizzax…) */
  cityPoints: { ref: string; regionRef: string; name: LocalizedText; location: Position }[];
}

/** Chegarasi yo'q shahar markazidan shu radiusgacha — o'sha shahar */
export const CITY_POINT_RADIUS_M = 15_000;
/** Soddalashtirilgan chegaralar orasidagi tirqishga tushgan nuqta — shu masofadagi eng yaqin hudud */
export const BORDER_SNAP_M = 2_000;
const SNAP_MARGIN_DEG = 0.03;

const DATA_FILE = new URL('../../../../data/uz-admin-areas.json', import.meta.url);

interface Area {
  ref: string;
  name: LocalizedText;
  polygons: PolygonCoords[];
  bbox: BBox;
}
interface DistrictArea extends Area {
  regionRef: string;
  kind: AdminAreaKind;
  area: number;
}

/**
 * Offline indeks: O'zbekiston viloyatlari va shahar/tumanlari chegaralari (OSM, ODbL) xotirada.
 * Qidiruv: bbox filtri + nuqta-poligon — mikrosekundlar, tashqi servis va limit yo'q.
 */
export class UzAdminAreaIndex extends AdminAreaIndex {
  readonly #regions: Map<string, Area>;
  readonly #districts: DistrictArea[];
  readonly #cityPoints: AdminAreasData['cityPoints'];
  /** areaNameKey → mos keladigan hududlar (shahar, tuman, viloyat alohida) */
  readonly #byName = new Map<
    string,
    { city: AdminAreaHit[]; district: AdminAreaHit[]; region: AdminAreaHit[] }
  >();

  constructor(data: AdminAreasData) {
    super();
    this.#regions = new Map(
      data.regions.map((r) => [r.ref, { ...r, bbox: bboxOf(r.polygons) }] as const),
    );
    this.#districts = data.districts.map((d) => ({
      ...d,
      bbox: bboxOf(d.polygons),
      area: polygonsArea(d.polygons),
    }));
    this.#cityPoints = data.cityPoints;
    const add = (
      names: LocalizedText,
      tier: 'city' | 'district' | 'region',
      hit: AdminAreaHit | null,
    ) => {
      if (!hit) return;
      for (const key of new Set([areaNameKey(names.uz), areaNameKey(names.ru)])) {
        if (!key) continue;
        const entry = this.#byName.get(key) ?? { city: [], district: [], region: [] };
        if (!entry[tier].some((h) => sameHit(h, hit))) entry[tier].push(hit);
        this.#byName.set(key, entry);
      }
    };
    for (const d of this.#districts)
      add(d.name, d.kind === 'CITY' ? 'city' : 'district', this.hit(d.regionRef, d));
    for (const c of this.#cityPoints)
      add(c.name, 'city', this.hit(c.regionRef, { ...c, kind: 'CITY' }));
    for (const r of this.#regions.values()) add(r.name, 'region', this.hit(r.ref, null));
  }

  findByName(name: string): AdminAreaHit | null {
    const entry = this.#byName.get(areaNameKey(name));
    if (!entry) return null;
    // Nomdagi qo'shimcha qaysi darajani nazarda tutganini aytadi: "Samarqand viloyati" — shahar emas
    const n = normalizeSearchText(name);
    const order = /(viloyat|viloyati|vil|oblast|respublikasi)$/.test(n)
      ? [entry.region, entry.city, entry.district]
      : /(tuman|tumani|rayon)$/.test(n)
        ? [entry.district, entry.city, entry.region]
        : [entry.city, entry.district, entry.region];
    for (const tier of order) {
      if (tier.length === 1) return tier[0] as AdminAreaHit;
      if (tier.length > 1) return null; // noaniq — taxmin qilmaymiz
    }
    return null;
  }

  static fromBundledFile(): UzAdminAreaIndex {
    return new UzAdminAreaIndex(JSON.parse(readFileSync(DATA_FILE, 'utf8')) as AdminAreasData);
  }

  locate(point: GeoPoint): AdminAreaHit | null {
    const p: Position = [point.lng, point.lat];

    // 1) Shahar/tuman poligoni. Ustma-ust tushsa (shahar tuman ichida) — kichigi aniqroq.
    const inside = this.#districts
      .filter((d) => inBBox(p, d.bbox) && pointInPolygons(p, d.polygons))
      .sort((a, b) => a.area - b.area)[0];
    if (inside) return this.hit(inside.regionRef, inside);

    // 2) Viloyat aniq, lekin shahar/tuman chegarasi yo'q (teshik yoki tirqish)
    const region = [...this.#regions.values()].find(
      (r) => inBBox(p, r.bbox) && pointInPolygons(p, r.polygons),
    );
    if (region) {
      const city = this.nearestCityPoint(point, region.ref);
      if (city) return this.hit(region.ref, { ...city, kind: 'CITY' });
      const near = this.nearestDistrict(p, region.ref);
      return this.hit(region.ref, near);
    }

    // 3) Viloyat chegarasidagi tirqish (yoki chegaradan biroz tashqarida)
    const near = this.nearestDistrict(p);
    return near ? this.hit(near.regionRef, near) : null;
  }

  private hit(
    regionRef: string,
    district: { ref: string; name: LocalizedText; kind: AdminAreaKind } | null,
  ): AdminAreaHit | null {
    const region = this.#regions.get(regionRef);
    if (!region) return null;
    return {
      region: { ref: region.ref, name: region.name },
      district: district ? { ref: district.ref, name: district.name, kind: district.kind } : null,
    };
  }

  private nearestCityPoint(point: GeoPoint, regionRef: string) {
    let best: AdminAreasData['cityPoints'][number] | null = null;
    let bestDistance = CITY_POINT_RADIUS_M;
    for (const c of this.#cityPoints) {
      if (c.regionRef !== regionRef) continue;
      const d = point.distanceTo(GeoPoint.of(c.location[1], c.location[0]));
      if (d <= bestDistance) [best, bestDistance] = [c, d];
    }
    return best;
  }

  private nearestDistrict(p: Position, regionRef?: string): DistrictArea | null {
    let best: DistrictArea | null = null;
    let bestDistance = BORDER_SNAP_M;
    for (const d of this.#districts) {
      if (regionRef && d.regionRef !== regionRef) continue;
      if (!inBBox(p, d.bbox, SNAP_MARGIN_DEG)) continue;
      const dist = distanceToPolygonsMeters(p, d.polygons);
      if (dist <= bestDistance) [best, bestDistance] = [d, dist];
    }
    return best;
  }
}

const sameHit = (a: AdminAreaHit, b: AdminAreaHit) =>
  a.region.ref === b.region.ref && a.district?.ref === b.district?.ref;
