import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { localizedText, Money } from '@polya/shared-kernel';
import { type Connection, Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { GeographyAdminService } from '../../src/modules/geography/index.js';
import { OpeningHours } from '../../src/modules/scheduling/index.js';
import { ADMIN_MENU } from '../../src/platform/telegram/main-menu.js';
import {
  type ApiCall,
  buttons,
  createTestBot,
  type FakeFailure,
  TelegramUserSim,
  texts,
} from '../support/telegram-sim.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const ADMIN = 8_600_001;
const OWNER = 8_600_002;
const STAFF = 8_600_003;
const PLAYER = 8_600_004;
/** Ikkinchi stadion egasi — keyin botni bloklaydi (403) */
const OWNER2 = 8_600_005;
/** Botni bloklagani allaqachon ma'lum — oluvchilar ro'yxatiga kirmaydi */
const OWNER3 = 8_600_006;

describe('Admin → owners/staff broadcast (e2e): TZ AD-6', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let db: Connection;
  let failNext: (chatId: number, failure: FakeFailure) => void;
  const sims = new Map<number, TelegramUserSim>();
  const u = (id: number) => sims.get(id) as TelegramUserSim;
  const received = (chatId: number) =>
    calls.filter(
      (c) =>
        (c.method === 'sendMessage' || c.method === 'sendPhoto') && c.payload.chat_id === chatId,
    );
  const userId = async (telegramId: number) =>
    String((await db.collection('users').findOne({ telegramId }))?._id);

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    failNext = test.failNext;
    app = await createTestApp(
      { MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl, ADMIN_TELEGRAM_IDS: String(ADMIN) },
      { bot: test.bot },
    );
    db = app.get<Connection>(getConnectionToken());
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    for (const id of [ADMIN, OWNER, STAFF, PLAYER, OWNER2, OWNER3]) {
      const sim = new TelegramUserSim(test.bot, calls, id, {
        first_name: 'U',
        language_code: 'uz',
      });
      sims.set(id, sim);
      await sim.send('/start');
      await sim.shareContact(`99890116${String(id).slice(-4)}`);
    }
    const venueOf = async (owner: number, name: string, approve: boolean) => {
      const ownerId = await userId(owner);
      const phone = (await db.collection('users').findOne({ telegramId: owner }))?.phone;
      await db
        .collection('users')
        .updateOne({ telegramId: owner }, { $set: { roles: ['PLAYER', 'OWNER'] } });
      const r = await app.get(RegisterVenueUseCase).execute({
        actor: { userId: ownerId, roles: ['OWNER'], phone, cityId: city.id },
        name,
        landmarkText: 'Markaz, bozor yonida',
        hours: OpeningHours.of(8, 0),
        pricePerHour: Money.of(150_000),
      });
      if (!r.ok) throw new Error(r.error);
      if (approve)
        await app
          .get(VenueManagementService)
          .approve(
            { userId: 'x', roles: ['ADMIN'], phone: null, cityId: null },
            r.value.venue.id as VenueId,
          );
      return r.value.venue.id;
    };
    const arena = await venueOf(OWNER, 'Arena', true);
    // Ko'rikdagi stadion egasi ham oluvchi
    await venueOf(OWNER2, 'Stadion Ikki', false);
    await venueOf(OWNER3, 'Stadion Uch', true);
    await db
      .collection('users')
      .updateOne({ telegramId: OWNER3 }, { $set: { botBlocked: true, botBlockedAt: new Date() } });
    // STAFF — Arena xodimi
    await db
      .collection('users')
      .updateOne({ telegramId: STAFF }, { $set: { roles: ['PLAYER', 'STAFF'] } });
    await db
      .collection('venues')
      .updateOne(
        { _id: new Types.ObjectId(arena) },
        { $set: { staffIds: [new Types.ObjectId(await userId(STAFF))] } },
      );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('the menu button shows audiences with reachable counts', async () => {
    const out = await u(ADMIN).send(ADMIN_MENU.broadcast);
    expect(texts(out).at(-1)).toContain('👥 Hammasi: 3 · 👤 Ownerlar: 2 · 🧑‍💼 Yordamchilar: 1');
    expect(buttons(out)).toEqual(
      expect.arrayContaining(['adm:ob:a:ALL', 'adm:ob:a:OWNERS', 'adm:ob:a:STAFF', 'adm:ob:x']),
    );
  });

  it('a non-admin cannot open it', async () => {
    const out = await u(OWNER).send('/broadcast');
    expect(texts(out).join('\n')).not.toContain('Kimga yuboramiz?');
    expect(buttons(await u(OWNER).press('adm:ob:a:ALL'))).not.toContain('adm:ob:x');
  });

  it('text to everyone: preview, confirm, delivered once to each owner and staff member', async () => {
    // Sozlash bosqichidagi xabarlar (start, kontakt) hisobga kirmasin
    calls.length = 0;
    await u(ADMIN).press('adm:ob:a:ALL');
    const preview = await u(ADMIN).send('📢 Yangilik: endi doimiy bron mavjud!');
    expect(texts(preview)).toContain('📢 Yangilik: endi doimiy bron mavjud!');
    expect(texts(preview).at(-1)).toContain('3 kishi');
    expect(buttons(preview)).toEqual(
      expect.arrayContaining(['adm:ob:go', 'adm:ob:re', 'adm:ob:x']),
    );
    // Xabar egalarga hali bormagan
    expect(received(OWNER)).toHaveLength(0);

    failNext(OWNER2, { error_code: 403, description: 'Forbidden: bot was blocked by the user' });
    const done = await u(ADMIN).press('adm:ob:go');
    expect(texts(done).at(-1)).toContain("navbatga qo'yildi");
    for (const id of [OWNER, STAFF])
      expect(received(id).map((c) => c.payload.text)).toEqual([
        '📢 Yangilik: endi doimiy bron mavjud!',
      ]);
    expect(received(PLAYER)).toHaveLength(0);
    expect(received(OWNER3)).toHaveLength(0);

    const id = buttons(done)
      .find((b) => b?.startsWith('adm:ob:s:'))
      ?.slice('adm:ob:s:'.length);
    const stats = texts(await u(ADMIN).press(`adm:ob:s:${id}`)).at(-1);
    expect(stats).toContain('Oluvchilar: 3 · ✅ yetkazildi 2 · 🔕 bloklagan 1 · ⚠️ xato 0');
  });

  it('a second press on "Yuborish" sends nothing again', async () => {
    const before = received(OWNER).length;
    const out = await u(ADMIN).press('adm:ob:go');
    expect(texts(out).at(-1)).toContain('allaqachon yuborilgan');
    expect(received(OWNER)).toHaveLength(before);
  });

  it('photo with caption to owners only; staff do not get it', async () => {
    await u(ADMIN).press('adm:ob:a:OWNERS');
    const preview = await u(ADMIN).sendPhoto('photo-news', "Yangi to'lov tizimi");
    expect(preview.some((c) => c.method === 'sendPhoto')).toBe(true);
    await u(ADMIN).press('adm:ob:go');
    const photo = received(OWNER).find((c) => c.method === 'sendPhoto');
    expect(photo?.payload.photo).toBe('photo-news');
    expect(photo?.payload.caption).toBe("Yangi to'lov tizimi");
    expect(received(STAFF).some((c) => c.method === 'sendPhoto')).toBe(false);
  });

  it('a too long caption is refused before anything is sent', async () => {
    await u(ADMIN).press('adm:ob:a:OWNERS');
    const out = await u(ADMIN).sendPhoto('photo-long', 'x'.repeat(1025));
    expect(texts(out).at(-1)).toContain('juda uzun');
    expect(buttons(out)).not.toContain('adm:ob:go');
    await u(ADMIN).press('adm:ob:x');
  });

  it('a menu button in the middle of the flow leaves it and works as usual', async () => {
    await u(ADMIN).press('adm:ob:a:ALL');
    const out = await u(ADMIN).send(ADMIN_MENU.stats);
    expect(texts(out).join('\n')).toContain('📊 Polya.top statistikasi');
    // Keyingi matn endi xabar sifatida qabul qilinmaydi
    expect(buttons(await u(ADMIN).send('salom'))).not.toContain('adm:ob:go');
  });

  it('/broadcasts lists recent broadcasts with results', async () => {
    const out = texts(await u(ADMIN).send('/broadcasts')).at(-1);
    expect(out).toContain('👤 Faqat ownerlar');
    expect(out).toContain('«📢 Yangilik: endi doimiy bron mavjud!»');
  });
});
