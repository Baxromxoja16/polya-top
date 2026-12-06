/**
 * TZ AD-6: Admin'ning stadion egalari va xodimlariga xabari (yangiliklar, e'lonlar).
 * Bu xizmat xabari, reklama emas: MK-2 limiti va MK-3 vaqt oynasi qo'llanmaydi, MK-6 (navbat) qo'llanadi.
 */

export const BROADCAST_AUDIENCES = ['ALL', 'OWNERS', 'STAFF'] as const;
export type BroadcastAudience = (typeof BROADCAST_AUDIENCES)[number];

export const isBroadcastAudience = (v: unknown): v is BroadcastAudience =>
  typeof v === 'string' && (BROADCAST_AUDIENCES as readonly string[]).includes(v);

/** Telegram cheklovlari: oddiy xabar — 4096, rasm izohi — 1024 belgi */
export const BROADCAST_TEXT_MAX = 4096;
export const BROADCAST_CAPTION_MAX = 1024;

/** Xabar mazmuni to'g'riligini tekshiradi; xato bo'lsa — sabab kodi */
export function validateBroadcastContent(
  text: string,
  photo: string | null,
): 'EMPTY' | 'TOO_LONG' | null {
  const length = [...text].length;
  if (!photo && length === 0) return 'EMPTY';
  if (length > (photo ? BROADCAST_CAPTION_MAX : BROADCAST_TEXT_MAX)) return 'TOO_LONG';
  return null;
}

export interface BroadcastStats {
  /** navbatga qo'yildi */
  queued: number;
  delivered: number;
  /** botni bloklagan (403) */
  blocked: number;
  failed: number;
}
export type BroadcastCounter = keyof BroadcastStats;

export const EMPTY_BROADCAST_STATS: BroadcastStats = {
  queued: 0,
  delivered: 0,
  blocked: 0,
  failed: 0,
};

export interface OwnerBroadcast {
  id: string;
  audience: BroadcastAudience;
  text: string;
  /** Telegram file_id */
  photo: string | null;
  /** Yuborgan admin'ning Telegram ID'si */
  createdBy: number;
  /** Yuborish paytidagi oluvchilar soni */
  recipients: number;
  stats: BroadcastStats;
  createdAt: Date;
}

/** Port — Mongo adapteri infrastructure'da. Hisoblagichlar atomik `$inc` bilan oshiriladi. */
export abstract class OwnerBroadcastStore {
  abstract create(input: Omit<OwnerBroadcast, 'id' | 'stats'>): Promise<OwnerBroadcast>;
  abstract increment(id: string, counter: BroadcastCounter, by?: number): Promise<void>;
  abstract findById(id: string): Promise<OwnerBroadcast | null>;
  abstract recent(limit: number): Promise<OwnerBroadcast[]>;
}
