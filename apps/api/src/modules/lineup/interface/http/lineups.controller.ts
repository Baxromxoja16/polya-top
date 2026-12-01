import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  type EditLineupRequest,
  editLineupSchema,
  type JoinLineupRequest,
  joinLineupSchema,
  type LineupAlertsDto,
  type LineupDto,
  type LineupFeedQuery,
  type LineupFeedResponse,
  type LineupRequestDto,
  lineupAlertsSchema,
  lineupFeedQuerySchema,
  type MyLineupsResponse,
  type OpenLineupRequest,
  openLineupSchema,
} from '@polya/contracts';
import { PhoneNumber, type Result } from '@polya/shared-kernel';
import { Auth, AuthGuard, type AuthPrincipal } from '../../../../platform/http/auth/auth.guard.js';
import { ZodValidationPipe } from '../../../../platform/http/zod-validation.pipe.js';
import { BookingService, isUnreliable } from '../../../booking/index.js';
import { CatalogQueries } from '../../../catalog/index.js';
import { type CityId, GeographyQueries } from '../../../geography/index.js';
import { IdentityQueries } from '../../../identity/index.js';
import {
  type ChangeError,
  type LineupActor,
  type LineupChange,
  LineupService,
} from '../../application/lineup.service.js';
import { LineupAlertsService } from '../../application/lineup-alerts.service.js';
import type { Lineup } from '../../domain/lineup.js';
import { LineupNotifier } from '../lineup-notifier.js';

/** Biznes xatosi → HTTP status; `code` bot bilan bir xil (LU-15) */
const FORBIDDEN = new Set(['PHONE_REQUIRED', 'RESTRICTED', 'FORBIDDEN']);
const UNPROCESSABLE = new Set([
  'TOO_LATE',
  'INVALID',
  'INVALID_NOTE',
  'NOT_ELIGIBLE',
  'BELOW_ACCEPTED',
]);

function fail(code: string): never {
  if (code === 'NOT_FOUND') throw notFound();
  const status = FORBIDDEN.has(code)
    ? HttpStatus.FORBIDDEN
    : UNPROCESSABLE.has(code)
      ? HttpStatus.UNPROCESSABLE_ENTITY
      : HttpStatus.CONFLICT;
  throw new HttpException({ code, message: `Lineup action rejected: ${code}` }, status);
}

const notFound = () =>
  new NotFoundException({ code: 'LINEUP_NOT_FOUND', message: 'Lineup not found' });

const FEED_RANGE = { today: 'TODAY', tomorrow: 'TOMORROW', all: 'ALL' } as const;

/**
 * TZ LU-15, 7.7: "O'yinchi qidiryapmiz" (Mini App uchun). Bot bilan bir xil use case'lar va
 * bir xil xabarnomalar (LineupNotifier) ishlatiladi.
 */
@Controller()
@UseGuards(AuthGuard)
export class LineupsController {
  readonly #logger = new Logger(LineupsController.name);

  constructor(
    private readonly lineups: LineupService,
    private readonly alerts: LineupAlertsService,
    private readonly notifier: LineupNotifier,
    private readonly identity: IdentityQueries,
    private readonly catalog: CatalogQueries,
    private readonly geography: GeographyQueries,
    private readonly bookings: BookingService,
  ) {}

  @Get('lineups')
  async feed(
    @Auth() auth: AuthPrincipal,
    @Query(new ZodValidationPipe(lineupFeedQuerySchema)) query: LineupFeedQuery,
  ): Promise<LineupFeedResponse> {
    await this.actor(auth);
    const city = await this.geography.getCity(query.cityId as CityId);
    if (!city) return { items: [], total: 0, nextCursor: null };
    const offset = Number(query.cursor ?? 0);
    const { items, total } = await this.lineups.feed(
      { userId: auth.userId, cityId: city.id, timeZone: city.timezone },
      FEED_RANGE[query.range],
      { limit: query.limit, offset },
    );
    const next = offset + items.length;
    return {
      items: await Promise.all(items.map((l) => this.toDto(l, auth.userId))),
      total,
      nextCursor: next < total ? String(next) : null,
    };
  }

  @Post('lineups')
  async open(
    @Auth() auth: AuthPrincipal,
    @Body(new ZodValidationPipe(openLineupSchema)) body: OpenLineupRequest,
  ): Promise<LineupDto> {
    const r = await this.lineups.open(await this.actor(auth), body);
    if (!r.ok) fail(r.error);
    // LU-13: obunachilarga — javobni kechiktirmaslik uchun fonda
    void this.notifier
      .sendAlerts(r.value)
      .catch((err: unknown) => this.#logger.warn({ err }, 'Lineup alerts failed'));
    return this.toDto(r.value, auth.userId);
  }

  @Get('lineups/:code')
  async one(@Auth() auth: AuthPrincipal, @Param('code') code: string): Promise<LineupDto> {
    await this.actor(auth);
    return this.toDto(await this.byCode(code), auth.userId);
  }

  @Patch('lineups/:code')
  async edit(
    @Auth() auth: AuthPrincipal,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(editLineupSchema)) body: EditLineupRequest,
  ): Promise<LineupDto> {
    const actor = await this.actor(auth);
    const lineup = await this.byCode(code);
    return this.changed(auth, await this.lineups.edit(actor, lineup.id, body));
  }

  @Post('lineups/:code/close')
  @HttpCode(200)
  async close(@Auth() auth: AuthPrincipal, @Param('code') code: string): Promise<LineupDto> {
    const actor = await this.actor(auth);
    const lineup = await this.byCode(code);
    return this.changed(auth, await this.lineups.close(actor, lineup.id));
  }

  @Post('lineups/:code/requests')
  async join(
    @Auth() auth: AuthPrincipal,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(joinLineupSchema)) body: JoinLineupRequest,
  ): Promise<LineupDto> {
    const actor = await this.actor(auth);
    const lineup = await this.byCode(code);
    const r = await this.lineups.requestJoin(actor, lineup.id, body.size);
    if (!r.ok) fail(r.error);
    await this.notifier.notifyRequest(r.value.lineup, r.value.request);
    return this.toDto(r.value.lineup, auth.userId);
  }

  @Post('lineups/:code/withdraw')
  @HttpCode(200)
  async withdraw(@Auth() auth: AuthPrincipal, @Param('code') code: string): Promise<LineupDto> {
    const actor = await this.actor(auth);
    const lineup = await this.byCode(code);
    return this.changed(auth, await this.lineups.withdraw(actor, lineup.id));
  }

  @Post('lineups/:code/leave')
  @HttpCode(200)
  async leave(@Auth() auth: AuthPrincipal, @Param('code') code: string): Promise<LineupDto> {
    const actor = await this.actor(auth);
    const lineup = await this.byCode(code);
    return this.changed(auth, await this.lineups.leave(actor, lineup.id));
  }

  /** LU-7, EC-L1: faqat e'lon egasi; qabulda raqamlar almashinadi */
  @Post('lineups/:code/requests/:userId/accept')
  @HttpCode(200)
  accept(
    @Auth() auth: AuthPrincipal,
    @Param('code') code: string,
    @Param('userId') userId: string,
  ) {
    return this.decide(auth, code, userId, (a, id) => this.lineups.accept(a, id, userId));
  }

  @Post('lineups/:code/requests/:userId/decline')
  @HttpCode(200)
  decline(
    @Auth() auth: AuthPrincipal,
    @Param('code') code: string,
    @Param('userId') userId: string,
  ) {
    return this.decide(auth, code, userId, (a, id) => this.lineups.decline(a, id, userId));
  }

  /** LU-9 */
  @Post('lineups/:code/requests/:userId/remove')
  @HttpCode(200)
  remove(
    @Auth() auth: AuthPrincipal,
    @Param('code') code: string,
    @Param('userId') userId: string,
  ) {
    return this.decide(auth, code, userId, (a, id) => this.lineups.remove(a, id, userId));
  }

  private async decide(
    auth: AuthPrincipal,
    code: string,
    userId: string,
    run: (actor: LineupActor, lineupId: string) => Promise<Result<LineupChange, ChangeError>>,
  ): Promise<LineupDto> {
    const actor = await this.actor(auth);
    const lineup = await this.byCode(code);
    if (!/^[0-9a-f]{24}$/.test(userId)) throw notFound();
    return this.changed(auth, await run(actor, lineup.id));
  }

  @Get('me/lineups')
  async mine(@Auth() auth: AuthPrincipal): Promise<MyLineupsResponse> {
    await this.actor(auth);
    const { authored, joined } = await this.lineups.mine(auth.userId);
    return {
      authored: await Promise.all(authored.map((l) => this.toDto(l, auth.userId))),
      joined: await Promise.all(joined.map((l) => this.toDto(l, auth.userId))),
    };
  }

  @Get('me/lineup-alerts')
  async alertsState(@Auth() auth: AuthPrincipal): Promise<LineupAlertsDto> {
    await this.actor(auth);
    return { enabled: await this.alerts.isEnabled(auth.userId) };
  }

  @Post('me/lineup-alerts')
  @HttpCode(200)
  async setAlerts(
    @Auth() auth: AuthPrincipal,
    @Body(new ZodValidationPipe(lineupAlertsSchema)) body: LineupAlertsDto,
  ): Promise<LineupAlertsDto> {
    await this.actor(auth);
    const account = await this.identity.accountOf(auth.userId);
    await this.alerts.setEnabled(auth.userId, await this.cityOf(account?.cityId), body.enabled);
    return { enabled: body.enabled };
  }

  /** Natija → xabarnoma (bot bilan bir xil) → DTO */
  private async changed(
    auth: AuthPrincipal,
    r: Result<LineupChange, ChangeError>,
  ): Promise<LineupDto> {
    if (!r.ok) fail(r.error);
    await this.notifier.notifyChanges(r.value, auth.userId);
    return this.toDto(r.value.lineup, auth.userId);
  }

  private async byCode(code: string): Promise<Lineup> {
    const lineup = /^LU-[0-9A-Z]{7}$/.test(code) ? await this.lineups.byCode(code) : null;
    if (!lineup) throw notFound();
    return lineup;
  }

  /** Obuna shu shahar e'lonlari uchun (LU-13); shahar tanlanmagan bo'lsa — yagona faol shahar (EC-C1) */
  private async cityOf(cityId: string | null | undefined): Promise<string | null> {
    if (cityId) return cityId;
    const cities = await this.geography.listCities({ activeOnly: true });
    return cities.length === 1 ? (cities[0]?.id ?? null) : null;
  }

  /** Token to'g'ri, lekin akkaunt bloklangan/o'chirilgan bo'lishi mumkin (TZ AD-2) */
  private async actor(auth: AuthPrincipal): Promise<LineupActor> {
    const account = await this.identity.accountOf(auth.userId);
    if (!account) {
      throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: 'User no longer exists' });
    }
    if (account.blocked) {
      throw new ForbiddenException({ code: 'ACCOUNT_BLOCKED', message: 'Account is blocked' });
    }
    return { userId: account.id, roles: account.roles, phone: account.phone };
  }

  private async reputation(userId: string) {
    const r = await this.bookings.reputationOf(userId);
    return { completed: r.completed, noShow: r.noShow, unreliable: isUnreliable(r) };
  }

  /** LU-6, LU-7: raqamlar faqat qabul qilinganda; so'rovlar ro'yxati faqat e'lon egasiga */
  private async toDto(l: Lineup, viewerId: string): Promise<LineupDto> {
    const [c, author] = await Promise.all([
      this.catalog.pitchContext(l.pitchId),
      this.identity.contactOf(l.authorId),
    ]);
    const isAuthor = l.authorId === viewerId;
    const mine = isAuthor ? null : l.activeRequestOf(viewerId);
    const phone = (p: string | null | undefined) => (p ? PhoneNumber.parse(p).format() : null);
    let requests: LineupRequestDto[] | null = null;
    if (isAuthor) {
      requests = [];
      for (const r of [...l.accepted, ...l.pending]) {
        const u = await this.identity.contactOf(r.userId);
        requests.push({
          userId: r.userId,
          name: u?.displayName ?? null,
          size: r.size,
          status: r.status,
          reputation: await this.reputation(r.userId),
          phone: r.status === 'ACCEPTED' ? phone(u?.phone) : null,
          createdAt: r.createdAt.toISOString(),
        });
      }
    }
    return {
      id: l.id,
      code: l.code,
      status: l.status,
      needed: l.needed,
      seatsLeft: l.seatsLeft,
      level: l.level,
      costPerPerson: l.costPerPerson,
      note: l.note,
      start: l.range.start.toISOString(),
      end: l.range.end.toISOString(),
      businessDate: l.businessDate,
      timeZone: c?.timeZone ?? 'Asia/Tashkent',
      joinDeadline: l.joinDeadline.toISOString(),
      venue: {
        id: l.venueId,
        name: c?.venue.name ?? '',
        landmarkText: c?.venue.landmarkText ?? '',
      },
      pitch: { id: l.pitchId, name: c?.pitchName ?? '' },
      author: { name: author?.displayName ?? null, reputation: await this.reputation(l.authorId) },
      isAuthor,
      myRequest: mine ? { status: mine.status, size: mine.size } : null,
      authorPhone: mine?.status === 'ACCEPTED' ? phone(author?.phone) : null,
      requests,
      createdAt: l.createdAt.toISOString(),
    };
  }
}
