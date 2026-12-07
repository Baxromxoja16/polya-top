import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { AuthPrincipal } from '../../../../platform/http/auth/auth.guard.js';
import type { Actor } from '../../../catalog/index.js';
import { IdentityQueries } from '../../../identity/index.js';

type AdminRequest = FastifyRequest & { principal?: AuthPrincipal; adminActor?: Actor };

/**
 * Frontend TZ 4.2: admin API faqat platforma adminlari uchun. `AuthGuard`dan KEYIN ishlaydi:
 * DB'dagi `ADMIN` roli VA `ADMIN_TELEGRAM_IDS` ro'yxati (env'dan chiqarilgan admin rolini keyingi
 * bot update'igacha saqlab tursa ham — web'da darhol huquqini yo'qotadi).
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly identity: IdentityQueries) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    const principal = request.principal;
    if (!principal) throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: 'Sign in' });
    const account = await this.identity.accountOf(principal.userId);
    if (!account)
      throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: 'User no longer exists' });
    if (account.blocked) {
      throw new ForbiddenException({ code: 'ACCOUNT_BLOCKED', message: 'Account is blocked' });
    }
    const isAdmin =
      account.roles.includes('ADMIN') &&
      this.identity.adminTelegramIds().includes(principal.telegramId);
    if (!isAdmin) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Admins only' });
    request.adminActor = {
      userId: account.id,
      roles: account.roles,
      phone: account.phone,
      cityId: account.cityId,
    };
    return true;
  }
}

/** `@UseGuards(AuthGuard, AdminGuard)` bilan: amalni bajaruvchi admin (Catalog `Actor` shaklida) */
export const AdminActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<AdminRequest>().adminActor;
  if (!actor) throw new UnauthorizedException();
  return actor;
});
