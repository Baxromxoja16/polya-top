/**
 * Ma'lumotlar migratsiyasi: ilova ishga tushganda (deploy) bir marta, avtomatik bajariladi.
 * Qoidalar:
 * - idempotent — yarmida uzilsa, keyingi ishga tushishda qaytadan xavfsiz davom etadi;
 * - tuzatib bo'lmaydigan yozuvni o'tkazib yuboradi va natijada aytadi (deploy'ni to'xtatmaydi);
 * - kutilmagan xato — tashlaydi: ilova ishga tushmaydi, eski versiya ishlashda davom etadi.
 */
export interface Migration {
  /** O'zgarmas, tartiblanadigan nom: `2026-12-13-legacy-cities-to-regions` */
  readonly id: string;
  /** Natija `schema_migrations` kolleksiyasida saqlanadi (audit va qo'lda qaytarish uchun) */
  up(): Promise<Record<string, unknown>>;
}

export const MIGRATIONS = Symbol('MIGRATIONS');
