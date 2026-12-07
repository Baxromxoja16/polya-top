import { Injectable } from '@nestjs/common';
import { type Composer, InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../../platform/telegram/bot-context.js';
import {
  type BotFeature,
  FeatureOrder,
  TelegramFeature,
} from '../../../../platform/telegram/bot-feature.js';
import { isAdmin, splitPipe } from '../../../../platform/telegram/guards.js';
import { ADMIN_MENU } from '../../../../platform/telegram/main-menu.js';
import type { Actor } from '../../../catalog/index.js';
import { ModerationService } from '../../application/moderation.service.js';
import { ModerationNotifier } from '../moderation-notifier.js';
import { adminText } from './admin.messages.js';

const actorOf = (ctx: BotContext): Actor => ({
  userId: ctx.currentUser?.id ?? '',
  roles: ctx.currentUser?.roles ?? [],
  phone: ctx.currentUser?.phone ?? null,
  cityId: ctx.currentUser?.cityId ?? null,
});

/**
 * TZ AD-2: `/blockuser`, `/unblockuser`, `/blockvenue` (tasdiq bilan, EC-B10), `/unblockvenue`.
 * Bloklash sababi stadion bloklanganda o'yinchilarga ko'rsatiladi.
 */
@Injectable()
@TelegramFeature(FeatureOrder.MODULE)
export class AdminModerationBotFeature implements BotFeature {
  constructor(
    private readonly moderation: ModerationService,
    private readonly notifier: ModerationNotifier,
  ) {}

  register(bot: Composer<BotContext>): void {
    const admin = bot.filter(isAdmin);

    // Admin menyusi: hozircha buyruq formatini ko'rsatadi (qadamma-qadam oqim — keyingi bosqich)
    admin.hears(ADMIN_MENU.block, (ctx) =>
      ctx.reply(
        [
          adminText.usageBlockUser,
          adminText.usageUnblockUser,
          adminText.usageBlockVenue,
          adminText.usageUnblockVenue,
        ].join('\n'),
      ),
    );
    admin.hears(ADMIN_MENU.transfer, (ctx) => ctx.reply(adminText.usageTransfer));

    admin.command('blockuser', async (ctx) => {
      const [ref, reason] = splitPipe(ctx.match);
      if (!ref) return void (await ctx.reply(adminText.usageBlockUser));
      const r = await this.moderation.blockUser(ref, reason || adminText.defaultReason);
      if (!r.ok) return void (await ctx.reply(this.errorText(r.error)));
      await this.notifier.userBlocked(r.value);
      await ctx.reply(adminText.userBlocked(r.value.bookings.length));
    });

    admin.command('unblockuser', async (ctx) => {
      const ref = ctx.match.trim();
      if (!ref) return void (await ctx.reply(adminText.usageUnblockUser));
      const r = await this.moderation.unblockUser(ref);
      await ctx.reply(r.ok ? adminText.userUnblocked : this.errorText(r.error));
    });

    admin.command('blockvenue', async (ctx) => {
      const [slug, reason] = splitPipe(ctx.match);
      if (!slug) return void (await ctx.reply(adminText.usageBlockVenue));
      const impact = await this.moderation.venueImpact(slug);
      if (!impact) return void (await ctx.reply(adminText.notFound));
      const why = reason || adminText.defaultReason;
      // Sabab callback'ga sig'maydi — sessiyada saqlanadi
      ctx.session.drafts = { ...ctx.session.drafts, adminBlockVenue: { reason: why } };
      await ctx.reply(
        adminText.confirmVenue({ name: impact.name, future: impact.future, reason: why }),
        {
          reply_markup: new InlineKeyboard().text(
            adminText.btnConfirmBlock,
            `adm:bv:${impact.venueId}`,
          ),
        },
      );
    });

    admin.callbackQuery(/^adm:bv:([0-9a-f]{24})$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      const reason = String(ctx.session.drafts?.adminBlockVenue?.reason ?? adminText.defaultReason);
      const r = await this.moderation.blockVenue(actorOf(ctx), ctx.match[1] as string, reason);
      if (!r.ok) return void (await ctx.reply(adminText.alreadyHandled));
      await this.notifier.venueBlocked(r.value.cancelled, reason);
      await ctx
        .editMessageReplyMarkup({ reply_markup: new InlineKeyboard() })
        .catch(() => undefined);
      await ctx.reply(adminText.venueBlocked(r.value.name, r.value.cancelled.length));
    });

    // EC-T10
    admin.command('transfervenue', async (ctx) => {
      const [slug, ref] = splitPipe(ctx.match);
      if (!slug || !ref) return void (await ctx.reply(adminText.usageTransfer));
      const r = await this.moderation.transferVenue(actorOf(ctx), slug, ref);
      if (!r.ok)
        return void (await ctx.reply(
          r.error === 'VENUE_NOT_FOUND'
            ? adminText.notFound
            : r.error === 'USER_NOT_FOUND'
              ? adminText.userNotFound
              : adminText.noChange,
        ));
      const { venueName, newOwner } = r.value;
      await this.notifier.ownershipTransferred(r.value);
      await ctx.reply(
        adminText.transferred(venueName, newOwner.displayName ?? String(newOwner.telegramId)),
      );
    });

    admin.command('unblockvenue', async (ctx) => {
      const slug = ctx.match.trim();
      if (!slug) return void (await ctx.reply(adminText.usageUnblockVenue));
      const r = await this.moderation.unblockVenue(actorOf(ctx), slug);
      if (r.ok) await ctx.reply(adminText.venueUnblocked(r.value));
      else await ctx.reply(r.error === 'NOT_FOUND' ? adminText.notFound : adminText.noChange);
    });
  }

  private errorText(error: 'NOT_FOUND' | 'IS_ADMIN' | 'NO_CHANGE'): string {
    return error === 'NOT_FOUND'
      ? adminText.notFound
      : error === 'IS_ADMIN'
        ? adminText.isAdmin
        : adminText.noChange;
  }
}
