/** TZ AD-4: foydalanuvchilar bo'yicha asosiy ko'rsatkichlar */
export interface UserCounts {
  total: number;
  newSince: number;
  owners: number;
  blocked: number;
  botBlocked: number;
}

/** TZ AD-4a: botni bloklagan foydalanuvchi (admin ro'yxati uchun) */
export interface BotBlockedUserView {
  telegramId: number;
  name: string;
  username: string | null;
  phone: string | null;
  roles: readonly string[];
  /** Qachon bloklagani (eng yangisi ro'yxatda birinchi) */
  blockedAt: Date;
  /**
   * `botBlockedAt` maydonidan oldingi yozuvlar: sana — oxirgi o'zgarish vaqti (`updatedAt`).
   * Bloklash belgisi qo'yilganda u ham yangilanadi, shuning uchun odatda aynan shu sana.
   */
  approximate: boolean;
}

export interface BotBlockedPage {
  items: BotBlockedUserView[];
  total: number;
}

export abstract class UserStatistics {
  abstract counts(since: Date): Promise<UserCounts>;
  /** Eng yangi bloklaganlar birinchi */
  abstract botBlocked(page: { limit: number; offset: number }): Promise<BotBlockedPage>;
}
