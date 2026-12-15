import { Injectable, Logger } from '@nestjs/common';
import {
  Clock,
  ConcurrencyConflictError,
  err,
  type GeoPoint,
  IdGenerator,
  type LocalizedText,
  normalizeSearchText,
  ok,
  type Result,
  slugify,
} from '@polya/shared-kernel';
import { type AdminAreaHit, AdminAreaIndex } from '../domain/admin-area.js';
import { City, type CityId, type District, type DistrictId } from '../domain/city.js';
import { CityRefTakenError, CityRepository, CitySlugTakenError } from '../domain/repositories.js';

export interface Placement {
  cityId: CityId;
  cityName: LocalizedText;
  cityIsActive: boolean;
  /** Kamdan-kam null: viloyat aniqlandi, shahar/tuman chegarasi topilmadi */
  districtId: DistrictId | null;
  districtName: LocalizedText | null;
}

/** OUTSIDE_COVERAGE — nuqta O'zbekiston hududida emas */
export type PlacementError = 'OUTSIDE_COVERAGE';

/** Har urinishda kamida bitta parallel so'rov yutadi — shuncha raqib bo'lsa ham yetadi */
const MAX_ATTEMPTS = 8;

/**
 * Stadion lokatsiyasidan shahar (viloyat) va hududni (shahar/tuman) aniqlaydi.
 * Bazada hali yo'q bo'lsa — avtomatik yaratadi: geografiya Admin aralashuvisiz kengayadi.
 * Nomlar foydalanuvchidan emas, chegaralar ma'lumotidan olinadi — "axlat" shahar paydo bo'lmaydi.
 */
@Injectable()
export class LocationPlacementService {
  readonly #logger = new Logger(LocationPlacementService.name);

  constructor(
    private readonly index: AdminAreaIndex,
    private readonly cities: CityRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  /** Faqat aniqlash, bazaga yozmaydi (masalan, egasiga oldindan ko'rsatish uchun). */
  locate(point: GeoPoint): AdminAreaHit | null {
    return this.index.locate(point);
  }

  /** Eski (admin qo'shgan) shahar nomidan hudud: "Olmaliq" → Toshkent viloyati · Olmaliq shahri */
  findByName(name: LocalizedText): AdminAreaHit | null {
    return this.index.findByName(name.uz) ?? this.index.findByName(name.ru);
  }

  async place(point: GeoPoint): Promise<Result<Placement, PlacementError>> {
    const hit = this.index.locate(point);
    if (!hit) return err('OUTSIDE_COVERAGE');
    return ok(await this.ensureArea(hit));
  }

  /** Aniqlangan hudud uchun shahar/hudud yozuvlarini topadi yoki yaratadi (idempotent). */
  async ensureArea(hit: AdminAreaHit): Promise<Placement> {
    // Ikki owner bir vaqtda yangi viloyat/tumanga stadion qo'shsa — biri yaratadi, ikkinchisi qayta o'qiydi
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.ensure(hit);
      } catch (error) {
        const raced =
          error instanceof CityRefTakenError || error instanceof ConcurrencyConflictError;
        if (!raced || attempt >= MAX_ATTEMPTS) throw error;
      }
    }
  }

  private async ensure(hit: AdminAreaHit): Promise<Placement> {
    const city =
      (await this.cities.findByExternalRef(hit.region.ref)) ?? (await this.createCity(hit));
    let district: District | null = null;
    if (hit.district) {
      const { ref, name } = hit.district;
      const key = normalizeSearchText(name.uz);
      district =
        city.districtByRef(ref) ??
        // Admin shu nom bilan qo'lda qo'shgan bo'lsa — o'shani ishlatamiz
        city.districts.find((d) => normalizeSearchText(d.name.uz) === key) ??
        null;
      if (!district) {
        district = city.addDistrict({
          id: this.ids.next() as DistrictId,
          name,
          externalRef: ref,
          now: this.clock.now(),
        });
        await this.cities.save(city);
        this.#logger.log({ city: city.slug, district: name.uz, ref }, 'geo.district.auto-created');
      }
    }
    return {
      cityId: city.id,
      cityName: city.name,
      cityIsActive: city.isActive,
      districtId: district?.id ?? null,
      districtName: district?.name ?? null,
    };
  }

  private async createCity(hit: AdminAreaHit): Promise<City> {
    const { ref, name } = hit.region;
    const base = slugify(name.uz) || 'hudud';
    // Admin shu nomli shaharni qo'lda qo'shgan bo'lsa — slug band; tashqi kalitdan qo'shimcha
    const slug = (await this.cities.findBySlug(base))
      ? `${base}-${ref.replace(/\D/g, '').slice(-6)}`
      : base;
    const city = City.create({
      id: this.ids.next() as CityId,
      slug,
      name,
      externalRef: ref,
      now: this.clock.now(),
    });
    try {
      await this.cities.save(city);
    } catch (error) {
      if (error instanceof CitySlugTakenError) throw new CityRefTakenError('Raced', { ref });
      throw error;
    }
    this.#logger.log({ city: slug, ref }, 'geo.city.auto-created');
    return city;
  }
}
