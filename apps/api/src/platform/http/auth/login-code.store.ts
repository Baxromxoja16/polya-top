import { createHash, randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../../redis/redis.module.js';

/** Frontend TZ 2.1: bir martalik kirish kodi 5 daqiqa yashaydi */
export const LOGIN_CODE_TTL_SECONDS = 5 * 60;

/** Crockford base32: 0/O, 1/I/L adashmaydi — kodni qo'lda terish oson */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 10;

const key = (code: string) => `auth:lc:${createHash('sha256').update(code).digest('base64url')}`;

/** `abcd-efgh jk`, `ABCDEFGHJK`, `0O`/`1IL` adashishlari → kanonik ko'rinish */
export function normalizeLoginCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/** Chiroyli ko'rinish: `ABCD-EFGH-JK` */
export const formatLoginCode = (code: string) => code.replace(/(.{4})(?=.)/g, '$1-');

/**
 * Brauzer uchun bir martalik kirish kodlari. Kod faqat bot orqali, ya'ni Telegram akkaunt egasiga
 * beriladi; Redis'da faqat xeshi turadi, GETDEL bilan bir marta ishlatiladi.
 * 32^10 ≈ 10^15 variant, 5 daqiqa va IP rate limit bilan tanlab topib bo'lmaydi.
 */
@Injectable()
export class LoginCodeStore {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async issue(userId: string): Promise<string> {
    let code = '';
    for (let i = 0; i < LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
    await this.redis.set(key(code), userId, 'EX', LOGIN_CODE_TTL_SECONDS);
    return code;
  }

  /** Kod egasining `userId`si yoki `null` (yo'q, eskirgan, ishlatilgan) */
  async consume(input: string): Promise<string | null> {
    const code = normalizeLoginCode(input);
    if (code.length !== LENGTH || [...code].some((c) => !ALPHABET.includes(c))) return null;
    return this.redis.getdel(key(code));
  }
}
