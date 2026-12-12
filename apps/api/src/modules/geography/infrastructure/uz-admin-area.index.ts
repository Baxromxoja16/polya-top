import { readFileSync } from 'node:fs';
import { GeoPoint, type LocalizedText } from '@polya/shared-kernel';
import {
  type AdminAreaHit,
  AdminAreaIndex,
  type AdminAreaKind,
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
