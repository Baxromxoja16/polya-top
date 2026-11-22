import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  addDays,
  FixedClock,
  localizedText,
  Money,
  zonedParts,
  zonedToUtc,
} from '@polya/shared-kernel';
import type { Connection } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BookingSweeper } from '../../src/modules/booking/index.js';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { GeographyAdminService } from '../../src/modules/geography/index.js';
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

describe('Standing booking via bot (e2e): TZ 4.4.2, SB-8', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let owner: TelegramUserSim;
  let ali: TelegramUserSim;
  let vali: TelegramUserSim;
  let db: Connection;
  let pitchId: string;
  const clock = new FixedClock(new Date());
  const day = addDays(zonedParts(clock.now(), TZ).date, 2);
  const sec = (hour: number, date = day) => Math.floor(zonedToUtc(date, hour, TZ).getTime() / 1000);
  const to = (chatId: number, out: ApiCall[]) =>
    out.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId);
  const during = async (work: () => Promise<unknown>) => {
    const from = calls.length;
    await work();
    return calls.slice(from);
  };

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      { MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl },
      { bot: test.bot, clock },
    );
    db = app.get<Connection>(getConnectionToken());
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    owner = new TelegramUserSim(test.bot, calls, OWNER);
    ali = new TelegramUserSim(test.bot, calls, ALI, { first_name: 'Ali', language_code: 'uz' });
    vali = new TelegramUserSim(test.bot, calls, VALI, { first_name: 'Vali', language_code: 'ru' });
    for (const [u, phone] of [
      [owner, '998901120001'],
      [ali, '998901120002'],
      [vali, '998901120003'],
    ] as const) {
      await u.send('/start');
      await u.shareContact(phone);
    }
    await db
      .collection('users')
      .updateOne({ telegramId: OWNER }, { $set: { roles: ['PLAYER', 'OWNER'] } });
    const ownerDoc = await db.collection('users').findOne({ telegramId: OWNER });
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: {
        userId: String(ownerDoc?._id),
        roles: ['OWNER'],
        phone: ownerDoc?.phone,
        cityId: city.id,
      },
      name: 'Haftalik Arena',
      landmarkText: '3-mikrorayon, bozor yonida',
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(150_000),
    });
    if (!r.ok) throw new Error(r.error);
    pitchId = r.value.pitch.id;
    await app
      .get(VenueManagementService)
      .approve(
        { userId: 'x', roles: ['ADMIN'], phone: null, cityId: null },
        r.value.venue.id as VenueId,
      );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('the booking summary offers "every week"; the standing summary shows rules and terms', async () => {
    const summary = await ali.press(`bk:d:${pitchId}:${sec(19)}:1`);
    expect(buttons(summary)).toContain(`sb:n:${pitchId}:${sec(19)}:1`);
    const out = await ali.press(`sb:n:${pitchId}:${sec(19)}:1`);
    const text = texts(out)[0] as string;
    expect(text).toContain('🔁 Doimiy bron');
    expect(text).toMatch(
      /Har (dushanba|seshanba|chorshanba|payshanba|juma|shanba|yakshanba) · 19:00–20:00/,
    );
    expect(text).toContain('ketma-ket 2 martagacha va 8 haftada 3 martagacha');
    expect(buttons(out)).toEqual(
      expect.arrayContaining([0, 4, 8, 12].map((w) => `sb:ok:${pitchId}:${sec(19)}:1:${w}`)),
    );
  });

  let seriesId = '';

  it('SB-1a: the request reaches the owner once; confirming books the weeks', async () => {
    const out = await ali.press(`sb:ok:${pitchId}:${sec(19)}:1:0`);
    expect(to(ALI, out)[0]?.payload.text).toMatch(/Doimiy bron so'rovi yuborildi \(PS-/);
    const ownerMsg = to(OWNER, out)[0];
    expect(ownerMsg?.payload.text).toContain("🔁 Yangi doimiy bron so'rovi");
    expect(ownerMsg?.payload.text).toContain('👤 Ali · 📱 +998 90 112 00 02');
    seriesId = String((await db.collection('standing_bookings').findOne())?._id);
    expect(buttons([ownerMsg as ApiCall])).toEqual([`sb:c:${seriesId}`, `sb:r:${seriesId}`]);

    const confirmed = await owner.press(`sb:c:${seriesId}`);
    expect(texts(confirmed).some((t) => t.includes('✅ Tasdiqlandi'))).toBe(true);
    expect(to(ALI, confirmed)[0]?.payload.text).toContain('🎉 Doimiy bron tasdiqlandi');
    expect(await db.collection('bookings').countDocuments({ status: 'CONFIRMED' })).toBe(3);
  });

  it('SB-13: my bookings mark series weeks and open the standing list', async () => {
    const list = await ali.send('📅 Mening bandlovlarim');
    expect(texts(list)[0]).toContain('🟢🔁');
    expect(buttons(list)).toContain('sb:mine');
    const mine = await ali.press('sb:mine');
    expect(buttons(mine)).toContain(`sb:v:${seriesId}`);
    const details = await ali.press(`sb:v:${seriesId}`);
    expect(texts(details)[0]).toContain("8 haftada o'tkazilgan: 0/3");
  });

  it('SB-8: the weekly reminder goes to the player only, with a share button; answers do not reach the owner', async () => {
    clock.set(new Date(sec(19) * 1000 - 20 * 3_600_000));
    const out = await during(() => app.get(BookingSweeper).run());
    const reminder = to(ALI, out).find((c) => String(c.payload.text).includes("Ertaga o'yin"));
    expect(reminder).toBeDefined();
    // biome-ignore lint/suspicious/noExplicitAny: Telegram markup
    const keys = ((reminder?.payload.reply_markup?.inline_keyboard ?? []) as any[][]).flat();
    const week = String(
      (await db.collection('bookings').findOne({ businessDate: day, status: 'CONFIRMED' }))?._id,
    );
    expect(keys.map((k) => k.callback_data ?? 'url')).toEqual([
      `sb:y:${week}`,
      `sb:s:${week}`,
      'url',
    ]);
    expect(keys[2].url).toMatch(/^https:\/\/t\.me\/share\/url\?url=/);
    // Owner'ga faqat odatdagi kunlik 21:00 jadvali (doimiy bron 🔁 belgisi bilan), eslatma emas
    expect(to(OWNER, out).map((c) => String(c.payload.text))).toEqual([
      expect.stringContaining('🟢🔁'),
    ]);
    // Takror ishlasa — qayta yuborilmaydi
    const again = await during(() => app.get(BookingSweeper).run());
    expect(to(ALI, again).some((c) => String(c.payload.text).includes("Ertaga o'yin"))).toBe(false);

    const coming = await ali.press(`sb:y:${week}`);
    expect(coming[0]).toMatchObject({ method: 'answerCallbackQuery' });
    expect(to(OWNER, coming)).toHaveLength(0);

    const skipped = await ali.press(`sb:s:${week}`);
    expect(texts(skipped)[0]).toContain("⏭ Bu hafta o'tkazildi");
    expect(to(OWNER, skipped)).toHaveLength(0);
    expect(
      (
        await db
          .collection('bookings')
          .findOne({ _id: new (await import('mongoose')).Types.ObjectId(week) })
      )?.skip,
    ).toBe(true);
  });

  it('SB-1b + EC-SB10: the owner opens a series for a registered player who can decline', async () => {
    const date = addDays(zonedParts(clock.now(), TZ).date, 3);
    const actions = await owner.press(`bk:os:${pitchId}:${sec(10, date)}`);
    expect(buttons(actions)).toContain(`sb:om:${pitchId}:${sec(10, date)}`);
    await owner.press(`sb:om:${pitchId}:${sec(10, date)}`);
    await owner.press(`sb:omh:${pitchId}:${sec(10, date)}:2`);
    const out = await owner.send('Vali 901120003');
    expect(texts(out).some((t) => t.includes('✅ Doimiy bron ochildi'))).toBe(true);
    const offer = to(VALI, out)[0];
    expect(offer?.payload.text).toContain('открыл для вас постоянную бронь');
    const opened = await db.collection('standing_bookings').findOne({ source: 'OWNER' });
    expect(buttons([offer as ApiCall])).toEqual([`sb:pc:${opened?._id}`]);

    const panel = await owner.press('sb:own');
    expect(texts(panel)[0]).toContain('🔁 Doimiy bronlar');

    await vali.press(`sb:pc:${opened?._id}`);
    const declined = await vali.press(`sb:pcy:${opened?._id}`);
    expect(texts(declined)[0]).toContain('Постоянная бронь отменена');
    expect(to(OWNER, declined)[0]?.payload.text).toContain('doimiy bronni bekor qildi');
    const valiDoc = await db.collection('users').findOne({ telegramId: VALI });
    expect(
      await db.collection('bookings').countDocuments({ playerId: valiDoc?._id, lateCancel: true }),
    ).toBe(0);
  });
});
