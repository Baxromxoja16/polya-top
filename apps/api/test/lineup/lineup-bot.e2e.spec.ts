import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { addDays, localizedText, Money, zonedParts, zonedToUtc } from '@polya/shared-kernel';
import type { Connection } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BookingService } from '../../src/modules/booking/index.js';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { GeographyAdminService } from '../../src/modules/geography/index.js';
import { LineupService } from '../../src/modules/lineup/index.js';
import { parseCost } from '../../src/modules/lineup/interface/telegram/lineup.bot.js';
import { OpeningHours } from '../../src/modules/scheduling/index.js';
import {
  type ApiCall,
  buttons,
  createTestBot,
  TelegramUserSim,
  texts,
} from '../support/telegram-sim.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const TZ = 'Asia/Tashkent';
const OWNER = 991_001;
const ALI = 991_002;
const VALI = 991_003;
const SOBIR = 991_004;
const NEWBIE = 991_005;

describe("Lineup via bot (e2e): TZ 4.10 — e'lon, lenta, qo'shilish, qaror, deep link", () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let db: Connection;
  let ali: TelegramUserSim;
  let vali: TelegramUserSim;
  let sobir: TelegramUserSim;
  let lineupId: string;
  let code: string;
  const ids: Record<number, string> = {};
  const day = addDays(zonedParts(new Date(), TZ).date, 1);
  const to = (chatId: number, out: ApiCall[]) =>
    out.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId);
  /** Inline tugmalardagi URL'lar (ulashish, xarita) */
  const urls = (out: ApiCall[]) =>
    out
      .flatMap((c) => (c.payload.reply_markup?.inline_keyboard ?? []) as { url?: string }[][])
      .flat()
      .flatMap((b) => (b.url ? [b.url] : []));

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      { MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl },
      { bot: test.bot },
    );
    db = app.get<Connection>(getConnectionToken());
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    const owner = new TelegramUserSim(test.bot, calls, OWNER);
    ali = new TelegramUserSim(test.bot, calls, ALI, { first_name: 'Ali', language_code: 'uz' });
    vali = new TelegramUserSim(test.bot, calls, VALI, { first_name: 'Vali', language_code: 'ru' });
    sobir = new TelegramUserSim(test.bot, calls, SOBIR, {
      first_name: 'Sobir',
      language_code: 'uz',
    });
    for (const [u, phone] of [
      [owner, '998901120001'],
      [ali, '998901120002'],
      [vali, '998901120003'],
    ] as const) {
      await u.send('/start');
      await u.shareContact(phone);
    }
    await sobir.send('/start'); // telefonsiz
    await db
      .collection('users')
      .updateOne({ telegramId: OWNER }, { $set: { roles: ['PLAYER', 'OWNER'] } });
    for (const tg of [OWNER, ALI, VALI, SOBIR]) {
      const doc = await db.collection('users').findOne({ telegramId: tg });
      ids[tg] = String(doc?._id);
    }
    const ownerDoc = await db.collection('users').findOne({ telegramId: OWNER });
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: {
        userId: ids[OWNER] as string,
        roles: ['OWNER'],
        phone: ownerDoc?.phone,
        cityId: city.id,
      },
      name: 'Olmaliq Arena',
      landmarkText: '5-mikrorayon, 21-maktab orqasida',
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(150_000),
    });
    if (!r.ok) throw new Error(r.error);
    await app
      .get(VenueManagementService)
      .approve(
        { userId: 'x', roles: ['ADMIN'], phone: null, cityId: null },
        r.value.venue.id as VenueId,
      );
    // Ali ertaga 20:00 ga maydon bandlagan va egasi tasdiqlagan
    const bookings = app.get(BookingService);
    const b = await bookings.request(
      { userId: ids[ALI] as string, roles: ['PLAYER'], phone: '+998901120002' },
      { pitchId: r.value.pitch.id, start: zonedToUtc(day, 20, TZ), hours: 1 },
    );
    if (!b.ok) throw new Error(b.error);
    await bookings.confirm(
      { userId: ids[OWNER] as string, roles: ['OWNER'], phone: null },
      b.value.booking.id,
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('LU-4: the menu item opens an empty feed with "give an ad" and "my ads"', async () => {
    const out = await ali.send("🤝 O'yinchi qidiryapmiz");
    expect(texts(out)[0]).toContain("Hozircha ochiq e'lon yo'q");
    expect(buttons(out)).toEqual(expect.arrayContaining(['lu:new', 'lu:mine', 'lu:f:t:0']));
  });

  it('LU-1…LU-3: the author goes through needed → level → cost → note → preview → publish', async () => {
    let out = await ali.press('lu:new');
    expect(texts(out)[0]).toContain("Necha o'yinchi kerak?");
    expect(buttons(out)).toContain('lu:nn:10');

    out = await ali.press('lu:nn:2');
    expect(buttons(out)).toEqual(['lu:nl:CASUAL', 'lu:nl:MEDIUM', 'lu:nl:STRONG', 'lu:nl:x']);
    out = await ali.press('lu:nl:MEDIUM');
    expect(buttons(out)).toContain('lu:nc:30000');
    out = await ali.press('lu:nc:30000');
    expect(texts(out)[0]).toContain("Izoh qo'shasizmi?");

    // EC-L17: telefon raqamli izoh qabul qilinmaydi
    out = await ali.send('Menga yozing +998 90 123 45 67');
    expect(texts(out)[0]).toContain('❌ Izoh');
    out = await ali.send('Forma oq rangda');
    const preview = texts(out).at(-1) as string;
    expect(preview).toContain("🤝 2 ta o'yinchi kerak — 2 ta joy qoldi");
    expect(preview).toContain("📊 Daraja: o'rta");
    expect(preview).toContain("💰 Bir kishiga: 30 000 so'm");
    expect(preview).toContain('💬 Forma oq rangda');

    out = await ali.press('lu:np');
    expect(texts(out)[0]).toContain("🎉 E'lon qilindi!");
    expect(urls(out)[0]).toMatch(
      /^https:\/\/t\.me\/share\/url\?url=https%3A%2F%2Ft\.me%2F.+start%3Dlu_/,
    );
    const manage = buttons(out).find((b) => b?.startsWith('lu:m:')) as string;
    lineupId = manage.slice('lu:m:'.length);
    const lineup = await app.get(LineupService).byId(lineupId);
    code = lineup?.code as string;
    expect(lineup?.needed).toBe(2);
  });

  it('LU-4: others see the ad in their language; the author does not see own ad in the feed', async () => {
    const out = await vali.send('🤝 Ищем игроков');
    expect(texts(out)[0]).toContain('Ищем игроков — объявлений: 1');
    expect(buttons(out)).toContain(`lu:v:${lineupId}`);
    const own = await ali.send("🤝 O'yinchi qidiryapmiz");
    expect(buttons(own)).not.toContain(`lu:v:${lineupId}`);
  });

  it('LU-5: a player without a phone is asked for it and then continues to the party size', async () => {
    let out = await sobir.press(`lu:j:${lineupId}`);
    expect(texts(out)[0]).toContain('telefon raqamingiz kerak');
    out = await sobir.shareContact('998901120004');
    expect(buttons(out)).toEqual(
      expect.arrayContaining([`lu:js:${lineupId}:1`, `lu:js:${lineupId}:2`]),
    );
  });

  it('LU-6 / LU-7: the author gets the request without a phone, accepts, and numbers are exchanged', async () => {
    let out = await vali.press(`lu:js:${lineupId}:1`);
    expect(texts(out)[0]).toContain('Заявка отправлена');
    const request = to(ALI, out)[0];
    expect(request?.payload.text).toContain("🤝 Yangi qo'shilish so'rovi");
    expect(request?.payload.text).toContain('👤 Vali');
    expect(request?.payload.text).not.toContain('+998');
    expect(buttons([request as ApiCall])).toEqual([
      `lu:a:${lineupId}:${ids[VALI]}`,
      `lu:d:${lineupId}:${ids[VALI]}`,
    ]);

    out = await ali.press(`lu:a:${lineupId}:${ids[VALI]}`);
    expect(texts(out)[0]).toContain('✅ Vali qabul qilindi · 📱 +998 90 112 00 03');
    expect(texts(out)[0]).toContain('Yana 1 ta joy bor.');
    const accepted = to(VALI, out)[0]?.payload.text as string;
    expect(accepted).toContain('🎉 Вас приняли!');
    expect(accepted).toContain('📱 +998 90 112 00 02');
  });

  it('LU-7: the last seat fills the ad; a second tap on an old button is answered (EC-T3)', async () => {
    await sobir.press(`lu:js:${lineupId}:1`);
    let out = await ali.press(`lu:a:${lineupId}:${ids[SOBIR]}`);
    expect(texts(out)[0]).toContain("🎉 Jamoa to'ldi!");
    expect((await app.get(LineupService).byId(lineupId))?.status).toBe('FULL');
    out = await ali.press(`lu:a:${lineupId}:${ids[SOBIR]}`);
    expect(out.find((c) => c.method === 'answerCallbackQuery')?.payload.show_alert).toBe(true);
  });

  it('LU-12 / EC-L9: a new user opens the shared link and sees the card (full)', async () => {
    const newbie = new TelegramUserSim(ali.bot, calls, NEWBIE, {
      first_name: 'Yangi',
      language_code: 'uz',
    });
    const out = await newbie.send(`/start lu_${code.slice(3)}`);
    expect(texts(out)[0]).toContain('🏟 Olmaliq Arena');
    expect(texts(out)[0]).toContain("✅ Bu e'londa joy qolmadi.");
    expect(buttons(out)).not.toContain(`lu:j:${lineupId}`);
  });

  it('LU-9: a player leaves, the ad reopens and the author is told', async () => {
    await vali.press(`lu:lv:${lineupId}`);
    const out = await vali.press(`lu:lvy:${lineupId}`);
    expect(texts(out)[0]).toContain('Вы вышли из игры');
    expect(to(ALI, out)[0]?.payload.text).toContain("🚪 Vali o'yindan chiqdi. Bo'sh joy: 1");
    expect((await app.get(LineupService).byId(lineupId))?.status).toBe('OPEN');
  });

  it('LU-11: the author closes the ad from the manage screen', async () => {
    const manage = await ali.press(`lu:m:${lineupId}`);
    expect(buttons(manage)).toEqual(
      expect.arrayContaining([`lu:ppl:${lineupId}`, `lu:en:${lineupId}`, `lu:cl:${lineupId}`]),
    );
    const out = await ali.press(`lu:cly:${lineupId}`);
    expect(texts(out)[0]).toContain("🔒 E'lon yopildi.");
    expect((await app.get(LineupService).byId(lineupId))?.status).toBe('CLOSED');
  });

  it('EC-O2-like cost parsing for "other amount"', () => {
    expect(parseCost('25k')).toBe(25_000);
    expect(parseCost("25 000 so'm")).toBe(25_000);
    expect(parseCost('25 ming')).toBe(25_000);
    expect(parseCost('0')).toBe(0);
    expect(parseCost('600k')).toBeNull();
    expect(parseCost('abc')).toBeNull();
  });
});
