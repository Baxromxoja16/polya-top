import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Composer, InlineKeyboard } from 'grammy';
import type { Env } from '../../../../config/env.schema.js';
import {
  formatLoginCode,
  LOGIN_CODE_TTL_SECONDS,
  LoginCodeStore,
} from '../../../../platform/http/auth/login-code.store.js';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import {
  type BotFeature,
  FeatureOrder,
  TelegramFeature,
} from '../../../../platform/telegram/bot-feature.js';
import { hasRole } from '../../../../platform/telegram/guards.js';
import { ADMIN_MENU } from '../../../../platform/telegram/main-menu.js';

/**
 * Web paneli bor rollar (frontend TZ 2). Owner/Staff paneli qo'shilganda shu ro'yxat kengayadi —
 * qolganlarga `/web` "noma'lum buyruq" bo'lib qoladi.
 */
export const WEB_PANEL_ROLES: readonly string[] = ['ADMIN'];

/**
 * Frontend TZ 2.1: `/web` (va admin menyusidagi `🖥 Web panel`) — brauzerga bir martalik kirish kodi.
 * Kod faqat shu chatga keladi; `WEB_APP_URL` bo'lsa havola ham beriladi.
 */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE)
export class WebLoginBotFeature implements BotFeature {
  readonly #webUrl: string | undefined;

  constructor(
    private readonly codes: LoginCodeStore,
    config: ConfigService<Env, true>,
  ) {
    this.#webUrl = config.get('WEB_APP_URL', { infer: true })?.replace(/\/+$/, '');
  }

  register(bot: Composer<BotContext>): void {
    const allowed = bot.filter((ctx) => WEB_PANEL_ROLES.some((role) => hasRole(ctx, role)));
    const issue = async (ctx: BotContext) => {
      const userId = ctx.currentUser?.id;
      if (!userId) return;
      const code = await this.codes.issue(userId);
      const link = this.#webUrl ? `${this.#webUrl}/auth/callback?code=${code}` : null;
      const minutes = LOGIN_CODE_TTL_SECONDS / 60;
      const text = [
        '🖥 Web panelga kirish',
        '',
        `Kod: ${formatLoginCode(code)}`,
        link ? `Havola: ${link}` : null,
        '',
        `Kod ${minutes} daqiqa amal qiladi va faqat bir marta ishlaydi. Uni hech kimga bermang.`,
      ]
        .filter((line) => line !== null)
        .join('\n');
      // Telegram URL tugmasida faqat ochiq https manzilni qabul qiladi (localhost — matnda)
      const markup =
        link?.startsWith('https://') === true
          ? { reply_markup: new InlineKeyboard().url('🔐 Panelni ochish', link) }
          : {};
      await ctx.reply(text, { ...markup, link_preview_options: { is_disabled: true } });
    };
    allowed.command('web', issue);
    allowed.hears(ADMIN_MENU.web, issue);
  }
}
