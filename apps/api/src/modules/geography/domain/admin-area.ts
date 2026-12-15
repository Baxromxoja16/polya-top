import { type GeoPoint, type LocalizedText, normalizeSearchText } from '@polya/shared-kernel';

/** [lng, lat] */
export type Position = readonly [number, number];
/** [tashqi halqa, ...teshiklar] */
export type PolygonCoords = readonly (readonly Position[])[];

export type AdminAreaKind = 'CITY' | 'DISTRICT';

export interface AdminAreaRef {
  /** Barqaror tashqi kalit, masalan `osm:r196251` */
  ref: string;
  name: LocalizedText;
}

/** Nuqta tushgan ma'muriy hudud: viloyat → shahar/tuman (ikki pog'ona, ichkariga kirilmaydi). */
export interface AdminAreaHit {
  region: AdminAreaRef;
  /** Kamdan-kam: viloyat aniq, lekin shahar/tuman chegarasi topilmadi */
  district: (AdminAreaRef & { kind: AdminAreaKind }) | null;
}

/**
 * Port: koordinatadan ma'muriy hududni aniqlaydi. O'zbekistondan tashqarida — `null`.
 * Implementatsiya offline (oldindan yig'ilgan chegaralar) — tarmoq so'rovi yo'q.
 */
export abstract class AdminAreaIndex {
  abstract locate(point: GeoPoint): AdminAreaHit | null;
  /**
   * Nom bo'yicha ("Olmaliq", "Алмалык", "Piskent tumani", "Samarqand viloyati").
   * Shahar → tuman → viloyat tartibida; bir xil darajada bir nechta mos kelsa — `null` (taxmin qilinmaydi).
   */
  abstract findByName(name: string): AdminAreaHit | null;
}

// normalizeSearchText'dan keyin (lotin, tinish belgilarisiz): "Olmaliq sh." → "olmaliq sh"
const NAME_SUFFIX =
  /\s+(shahri|shahar|sh|tumani|tuman|t|viloyati|viloyat|vil|respublikasi|gorod|rayon|oblast)$/;
const NAME_PREFIX = /^(g|gorod|shahar|sh)\s+/;

/** Taqqoslash kaliti: transliteratsiya qilingan, qo'shimchasiz ("Olmaliq shahri" ≡ "olmaliq") */
export function areaNameKey(name: string): string {
  let key = normalizeSearchText(name);
  for (let i = 0; i < 2; i++) key = key.replace(NAME_SUFFIX, '').replace(NAME_PREFIX, '').trim();
  return key;
}

// ---------- sof geometriya (indeks implementatsiyalari uchun) ----------

export function pointInRing([x, y]: Position, ring: readonly Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as Position;
    const [xj, yj] = ring[j] as Position;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPolygons(p: Position, polygons: readonly PolygonCoords[]): boolean {
  return polygons.some(
    ([outer, ...holes]) =>
      outer !== undefined && pointInRing(p, outer) && !holes.some((h) => pointInRing(p, h)),
  );
}

/** Tekislikdagi taxminiy maydon (gradus²) — ustma-ust tushgan hududlardan kichigini tanlash uchun. */
export function polygonsArea(polygons: readonly PolygonCoords[]): number {
  let total = 0;
  for (const [outer, ...holes] of polygons) {
    if (!outer) continue;
    total += Math.abs(ringArea(outer)) - holes.reduce((s, h) => s + Math.abs(ringArea(h)), 0);
  }
  return total;
}

function ringArea(ring: readonly Position[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as Position;
    const [xj, yj] = ring[j] as Position;
    s += (xj + xi) * (yj - yi);
  }
  return s / 2;
}

const M_PER_DEG = 111_320;

/** Nuqtadan hudud chegarasigacha eng qisqa masofa, metrda (kichik masofalar uchun ekvirektangulyar). */
export function distanceToPolygonsMeters(p: Position, polygons: readonly PolygonCoords[]): number {
  const kx = Math.cos((p[1] * Math.PI) / 180);
  let best = Number.POSITIVE_INFINITY;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const d = segmentDistance(p, ring[i - 1] as Position, ring[i] as Position, kx);
        if (d < best) best = d;
      }
    }
  }
  return best * M_PER_DEG;
}

function segmentDistance(p: Position, a: Position, b: Position, kx: number): number {
  const px = p[0] * kx;
  const ax = a[0] * kx;
  const bx = b[0] * kx;
  const dx = bx - ax;
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(px - ax - t * dx, p[1] - a[1] - t * dy);
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function bboxOf(polygons: readonly PolygonCoords[]): BBox {
  const box = { minX: 180, minY: 90, maxX: -180, maxY: -90 };
  for (const polygon of polygons)
    for (const [x, y] of polygon[0] ?? []) {
      if (x < box.minX) box.minX = x;
      if (x > box.maxX) box.maxX = x;
      if (y < box.minY) box.minY = y;
      if (y > box.maxY) box.maxY = y;
    }
  return box;
}

/** `marginDeg` — atrofidagi qo'shimcha zona (yaqin chegarani qidirish uchun) */
export function inBBox([x, y]: Position, b: BBox, marginDeg = 0): boolean {
  return (
    x >= b.minX - marginDeg &&
    x <= b.maxX + marginDeg &&
    y >= b.minY - marginDeg &&
    y <= b.maxY + marginDeg
  );
}
