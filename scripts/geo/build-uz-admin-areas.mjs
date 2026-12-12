#!/usr/bin/env node
/**
 * O'zbekiston ma'muriy chegaralarini OpenStreetMap'dan olib, backend uchun ixcham JSON yasaydi:
 *   viloyat (OSM admin_level 4; Qoraqalpog'iston — 3) → shahar/tuman (admin_level 6).
 *
 * Mahsulot qoidasi: faqat ikki pog'ona. Toshkent shahri (OSM'da alohida 4-daraja) —
 * "Toshkent viloyati → Toshkent shahri" sifatida yoziladi, uning ichidagi tumanlar olinmaydi.
 *
 * Ba'zi shaharlarning (Namangan, Jizzax…) OSM'da 6-darajali chegarasi yo'q — ular tumanlar orasida
 * "teshik" bo'lib qoladi. Shunday `place=city` markazlari `cityPoints` sifatida yoziladi: teshikka
 * tushgan nuqta eng yaqin markazning shahriga biriktiriladi.
 *
 * Ishga tushirish (repo ildizidan):
 *   node scripts/geo/build-uz-admin-areas.mjs [--from overpass-dump.json ...]
 * Natija: apps/api/data/uz-admin-areas.json (commit qilinadi; runtime'da tarmoq kerak emas).
 *
 * Ma'lumot © OpenStreetMap hissadorlari, ODbL litsenziyasi.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = resolve(ROOT, 'apps/api/data/uz-admin-areas.json');
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const QUERY = `[out:json][timeout:300];
area["ISO3166-1"="UZ"][admin_level=2]->.uz;
(
  rel(area.uz)["boundary"="administrative"]["admin_level"~"^(4|6)$"];
  rel["ISO3166-2"="UZ-QR"]["boundary"="administrative"];
  node(area.uz)["place"="city"];
);
out geom;`;
/** Douglas–Peucker chegarasi, gradusda (~30 m). Stadion aniqligi uchun yetarli, fayl ~1–2 MB. */
const TOLERANCE = 0.0003;
const TASHKENT_CITY = 'UZ-TK';
const TASHKENT_REGION = 'UZ-TO';

// ---------- yuklab olish ----------

async function fetchOverpass() {
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': 'uz-admin-areas-builder/1.0',
        },
        body: new URLSearchParams({ data: QUERY }),
      });
      if (res.ok) return await res.json();
      console.warn(`${url}: HTTP ${res.status}`);
    } catch (error) {
      console.warn(`${url}: ${error.message}`);
    }
    const wait = 15_000 * 2 ** Math.floor(attempt / ENDPOINTS.length);
    console.warn(`qayta urinish ${wait / 1000}s dan keyin…`);
    await new Promise((r) => setTimeout(r, wait));
  }
  throw new Error('Overpass javob bermadi');
}

// ---------- geometriya ----------

const key = ([x, y]) => `${x},${y}`;

/** Relation a'zolari (way'lar) dan yopiq halqalar yig'adi. */
function assembleRings(ways) {
  const pending = ways.map((w) => w.map((p) => [p.lon, p.lat])).filter((w) => w.length > 1);
  const rings = [];
  while (pending.length) {
    let ring = pending.pop();
    let guard = 0;
    while (key(ring[0]) !== key(ring.at(-1)) && guard++ < 100_000) {
      const tail = key(ring.at(-1));
      const i = pending.findIndex((w) => key(w[0]) === tail || key(w.at(-1)) === tail);
      if (i < 0) break; // ochiq qoldi — OSM'dagi uzilish, tashlab yuboriladi
      const [next] = pending.splice(i, 1);
      ring = ring.concat((key(next[0]) === tail ? next : next.reverse()).slice(1));
    }
    if (ring.length >= 4 && key(ring[0]) === key(ring.at(-1))) rings.push(ring);
  }
  return rings;
}

function simplify(points, tol) {
  if (points.length <= 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(points[i], points[a], points[b]);
      if (d > max) [max, idx] = [d, i];
    }
    if (max > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = points.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : points;
}

function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const inPolygons = (p, polygons) =>
  polygons.some(([outer, ...holes]) => inRing(p, outer) && !holes.some((h) => inRing(p, h)));

const round = (ring) =>
  ring.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]);

/** Relation → MultiPolygon koordinatalari: [[outer, ...holes], ...] */
function toPolygons(rel) {
  const ways = (role) =>
    rel.members
      .filter((m) => m.type === 'way' && m.role === role && m.geometry)
      .map((m) => m.geometry);
  const outers = assembleRings([...ways('outer'), ...ways('')]);
  const inners = assembleRings(ways('inner'));
  const polygons = outers.map((o) => [round(simplify(o, TOLERANCE))]);
  for (const inner of inners) {
    const holder = polygons.find(([outer]) => inRing(inner[0], outer));
    if (holder) holder.push(round(simplify(inner, TOLERANCE)));
  }
  return polygons;
}

// ---------- nomlar ----------

const SUFFIX = /\s+(viloyati|tumani|shahri|respublikasi)$/i;
/** OSM'da ruscha nomi yo'q yoki lotincha yozilganlar */
const RU_OVERRIDES = { 'Urganch shahri': 'Ургенч' };

const cleanUz = (s) =>
  s
    .trim()
    .replace(/\s+hokimiyati$/i, '')
    .replace(/\s+rayon[ıi]$/i, ' tumani')
    .replace(SUFFIX, (m) => m.toLowerCase()) // "Gurlan Tumani" → "Gurlan tumani"
    .replace(/[‘’`ʼʻ]/g, "'");

/** name:uz ba'zan qo'shimchasiz ("Angren") — qo'shimchali variant afzal, bo'lmasa ruschadan aniqlanadi. */
function uzName(tags) {
  const candidates = [tags['name:uz'], tags.name].filter(Boolean).map(cleanUz);
  const withSuffix = candidates.find((c) => SUFFIX.test(c));
  if (withSuffix) return withSuffix;
  const base = (candidates[0] ?? '').replace(/\s*\(.*\)$/, '');
  return /район/i.test(tags['name:ru'] ?? '') ? `${base} tumani` : `${base} shahri`;
}

function ruName(tags, uz) {
  const ru = (tags['name:ru'] ?? tags.name ?? '').replace(/\s+горхокимият$/i, '').trim();
  return RU_OVERRIDES[uz] ?? ru;
}

const kindOf = (uz) => (/\bshahri$/.test(uz) ? 'CITY' : 'DISTRICT');

// ---------- asosiy oqim ----------

async function main() {
  const fromIdx = process.argv.indexOf('--from');
  const files = fromIdx > 0 ? process.argv.slice(fromIdx + 1) : [];
  const dumps = files.length
    ? await Promise.all(files.map(async (f) => JSON.parse(await readFile(f, 'utf8'))))
    : [await fetchOverpass()];
  const dump = { osm3s: dumps[0].osm3s, elements: dumps.flatMap((d) => d.elements) };

  const rels = dump.elements.filter((e) => e.type === 'relation');
  const regionRels = rels.filter((r) => r.tags['ISO3166-2']?.startsWith('UZ-'));
  const districtRels = rels.filter((r) => r.tags.admin_level === '6');

  const regions = regionRels
    .map((r) => ({
      ref: `osm:r${r.id}`,
      iso: r.tags['ISO3166-2'],
      name: {
        uz: r.tags['ISO3166-2'] === 'UZ-QR' ? "Qoraqalpog'iston Respublikasi" : uzName(r.tags),
        ru: r.tags['ISO3166-2'] === 'UZ-QR' ? 'Республика Каракалпакстан' : ruName(r.tags),
      },
      polygons: toPolygons(r),
    }))
    .filter((r) => r.polygons.length);

  const tkCity = regions.find((r) => r.iso === TASHKENT_CITY);
  const tkRegion = regions.find((r) => r.iso === TASHKENT_REGION);
  if (!tkCity || !tkRegion) throw new Error('Toshkent chegaralari topilmadi');

  /** Tuman qaysi viloyatga tegishli: halqa uchlarining ko'pchiligi yotgan viloyat */
  const parentOf = (polygons) => {
    const pts = polygons.flatMap(([outer]) => outer);
    const step = Math.max(1, Math.floor(pts.length / 60));
    const sample = pts.filter((_, i) => i % step === 0);
    let best = null;
    let bestScore = 0;
    for (const region of regions) {
      const score = sample.filter((p) => inPolygons(p, region.polygons)).length;
      if (score > bestScore) [best, bestScore] = [region, score];
    }
    return best;
  };

  const districts = [];
  for (const r of districtRels) {
    const polygons = toPolygons(r);
    if (!polygons.length) {
      console.warn(`geometriyasiz: ${r.id} ${r.tags.name}`);
      continue;
    }
    const parent = parentOf(polygons);
    if (!parent) {
      console.warn(`viloyati aniqlanmadi: ${r.id} ${r.tags.name}`);
      continue;
    }
    if (parent.iso === TASHKENT_CITY) continue; // Toshkent shahri ichidagi tumanlar — ichkariga kirmaymiz
    const uz = uzName(r.tags);
    districts.push({
      ref: `osm:r${r.id}`,
      regionRef: parent.ref,
      kind: kindOf(uz),
      name: { uz, ru: ruName(r.tags, uz) },
      polygons,
    });
  }

  // Chegarasi yo'q shaharlar: markaz hech bir shahar/tuman poligoniga tushmaydi
  const cityPoints = [];
  for (const n of dump.elements.filter((e) => e.type === 'node' && e.tags?.place === 'city')) {
    const p = [n.lon, n.lat];
    if (districts.some((d) => inPolygons(p, d.polygons))) continue;
    const region = regions.find((r) => inPolygons(p, r.polygons));
    if (!region || region.iso === TASHKENT_CITY) continue;
    const base = cleanUz(n.tags['name:uz'] ?? n.tags.name);
    const uz = `${base} shahri`;
    cityPoints.push({
      ref: `osm:n${n.id}`,
      regionRef: region.ref,
      name: { uz, ru: ruName(n.tags, uz) },
      location: round([p])[0],
    });
  }
  // Toshkent shahri — Toshkent viloyati ichida bitta shahar sifatida
  districts.push({
    ref: tkCity.ref,
    regionRef: tkRegion.ref,
    kind: 'CITY',
    name: { uz: 'Toshkent shahri', ru: 'Ташкент' },
    polygons: tkCity.polygons,
  });

  const out = {
    source: 'OpenStreetMap contributors, ODbL — https://www.openstreetmap.org/copyright',
    generatedAt: new Date().toISOString(),
    osmTimestamp: dump.osm3s?.timestamp_osm_base ?? null,
    regions: regions.filter((r) => r.iso !== TASHKENT_CITY).map(({ iso, ...rest }) => rest),
    districts: districts.sort((a, b) => a.name.uz.localeCompare(b.name.uz)),
    cityPoints,
  };
  await writeFile(OUT, `${JSON.stringify(out)}\n`);
  const size = (Buffer.byteLength(JSON.stringify(out)) / 1024 / 1024).toFixed(2);
  console.log(
    `${OUT}: ${out.regions.length} viloyat, ${out.districts.length} shahar/tuman, ` +
      `${cityPoints.length} chegarasiz shahar (${cityPoints.map((c) => c.name.uz).join(', ')}), ${size} MB`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
