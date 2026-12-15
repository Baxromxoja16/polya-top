import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Connection } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ApiCall,
  buttons,
  createTestBot,
  TelegramUserSim,
  texts,
} from '../support/telegram-sim.js';
import { createTestApp, type Infra, startInfra } from '../support/test-app.js';

const ADMIN = 940_001;
const OWNER = 940_002;
const OWNER_LABEL = '🏟 Stadion egasiman';
/** Olmaliq markazi — Toshkent viloyati → Olmaliq shahri */
const OLMALIQ = { lat: 40.8447, lng: 69.5983 };
/** Keyin havola bilan tuzatilgan stadion nuqtasi (shu shahar ichida) */
const PIN = { lat: 40.8461, lng: 69.6012 };

describe('Owner onboarding via bot (e2e): TZ VC-1, VC-2, EC-O1…O3, location → area', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let admin: TelegramUserSim;
  let owner: TelegramUserSim;
  let db: Connection;

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      { MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl, ADMIN_TELEGRAM_IDS: String(ADMIN) },
      { bot: test.bot },
    );
    db = app.get<Connection>(getConnectionToken());
    admin = new TelegramUserSim(test.bot, calls, ADMIN);
    owner = new TelegramUserSim(test.bot, calls, OWNER);
    await admin.send('/start');
    await admin.send('/addcity Olmaliq | Алмалык');
    await owner.send('/start');
    await owner.shareContact('998901234567');
    await db
      .collection('users')
      .updateOne({ telegramId: OWNER }, { $set: { roles: ['PLAYER', 'OWNER'] } });
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('owner panel is empty and offers to add a venue', async () => {
    const out = await owner.send(OWNER_LABEL);
    expect(texts(out)[0]).toContain("Sizda hali stadion yo'q");
    expect(buttons(out)).toEqual(['cat:new']);
  });

  it('EC-O1: an abandoned draft can be resumed', async () => {
    await owner.press('cat:new');
    await owner.send('Olmaliq Arena');
    await owner.send('⚙️ Sozlamalar'); // menyuga chiqib ketdi
    const out = await owner.press('cat:new');
    expect(texts(out)[0]).toContain('tugallanmagan stadion bor: «Olmaliq Arena»');
    const resumed = await owner.press('cat:onb:resume');
    expect(texts(resumed)[0]).toMatch(/^2\/5\. 📍 Stadion qayerda joylashgan\?/);
    // "Men hozir stadiondaman" — Telegram joriy joylashuv tugmasi
    const asked = resumed.find((c) => c.method === 'sendMessage');
    const keyboard = asked?.payload.reply_markup?.keyboard as {
      text: string;
      request_location?: boolean;
    }[][];
    expect(keyboard?.[0]?.[0]).toEqual({
      text: '📍 Men hozir stadiondaman',
      request_location: true,
    });
  });

  it('plain text is not a location', async () => {
    expect(texts(await owner.send('Olmaliq, 5-mikrorayon'))[0]).toContain('Bu lokatsiya emas');
  });

  it('a map link without coordinates is explained', async () => {
    const out = await owner.send('https://www.google.com/maps/place/Olmaliq+Arena');
    expect(texts(out)[0]).toContain("Havoladan stadion nuqtasini o'qiy olmadim");
  });

  it('a location outside Uzbekistan is refused and asked again', async () => {
    const out = await owner.sendLocation(43.24, 76.9); // Olmaota
    expect(texts(out)[0]).toContain("O'zbekiston hududida emas");
  });

  it('the region and city/district are detected from the location', async () => {
    const out = await owner.sendLocation(OLMALIQ.lat, OLMALIQ.lng, 14.7);
    expect(texts(out)[0]).toBe(
      "✅ Toshkent viloyati · Olmaliq shahri\nNoto'g'ri bo'lsa — shunchaki boshqa lokatsiya yuboring.",
    );
    expect(texts(out)[1]).toMatch(/^3\/5\. Orientir/);
    const keyboard = out.at(-1)?.payload.reply_markup?.keyboard as { text: string }[][];
    expect(keyboard?.[0]?.[0]?.text).toBe("⏭ O'tkazib yuborish");
    // Hali bazaga yozilmaydi — stadion yuborilganda yaratiladi
    expect(await db.collection('cities').countDocuments({ externalRef: { $type: 'string' } })).toBe(
      0,
    );
  });

  it('validates landmark (EC-O4)', async () => {
    expect(texts(await owner.send('bor'))[0]).toContain('kamida 5 belgi');
  });

  it('a map link sent later replaces the point and repeats the current question', async () => {
    const out = await owner.send(
      `https://www.google.com/maps/place/Arena/@40.80,69.50,15z/data=!3d${PIN.lat}!4d${PIN.lng}`,
    );
    expect(out.find((c) => c.method === 'sendLocation')?.payload).toMatchObject({
      latitude: PIN.lat,
      longitude: PIN.lng,
    });
    expect(texts(out)[0]).toBe('✅ Lokatsiya yangilandi: Toshkent viloyati · Olmaliq shahri');
    expect(texts(out)[1]).toMatch(/^3\/5\. Orientir/);
  });

  it('the landmark can be skipped; hour presets show overnight hours explicitly (EC-O3)', async () => {
    const asked = await owner.send("⏭ O'tkazib yuborish");
    expect(buttons(asked)).toEqual([
      'cat:onb:h:8:0',
      'cat:onb:h:16:2',
      'cat:onb:h:7:23',
      'cat:onb:h:other',
    ]);
    const out = await owner.press('cat:onb:h:16:2');
    expect(texts(out)[0]).toBe('🕒 Ish vaqti: 16:00–02:00 (yarim tundan keyin ertasi kungacha)');
    expect(texts(out)[1]).toMatch(/^5\/5\./);
  });

  it('EC-O2: "150" asks for confirmation as 150 000', async () => {
    const out = await owner.send('150');
    expect(texts(out)).toEqual(["150 000 so'm demoqchimisiz?"]);
    expect(buttons(out)).toEqual(['cat:onb:p:150000']);
  });

  let reviewButtons: string[] = [];

  it('VC-2: confirming submits the venue for review and notifies admins', async () => {
    const out = await owner.press('cat:onb:p:150000');
    expect(texts(out)[0]).toContain('✅ «Olmaliq Arena» yuborildi');
    expect(texts(out)[0]).toContain('50%');

    const toAdmin = out.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === ADMIN);
    expect(toAdmin).toHaveLength(1);
    expect(toAdmin[0]?.payload.text).toContain('🕒 16:00–02:00');
    expect(toAdmin[0]?.payload.text).toContain("💰 150 000 so'm/soat");
    expect(toAdmin[0]?.payload.text).toContain('📱 +998 90 123 45 67');
    expect(toAdmin[0]?.payload.text).toContain('🗺 Toshkent viloyati · Olmaliq shahri');
    expect(toAdmin[0]?.payload.text).toContain(
      `🧭 https://maps.google.com/?q=${PIN.lat},${PIN.lng} (havoladan)`,
    );
    expect(toAdmin[0]?.payload.text).toContain('📍 Olmaliq shahri, Toshkent viloyati');
    reviewButtons = buttons(toAdmin);

    const venues = await db.collection('venues').find().toArray();
    expect(venues).toHaveLength(1);
    expect(venues[0]).toMatchObject({
      name: 'Olmaliq Arena',
      status: 'PENDING_REVIEW',
      completeness: 50,
      // Orientir o'tkazib yuborildi — hudud nomi; nuqta — keyin yuborilgan havoladan
      landmarkText: 'Olmaliq shahri, Toshkent viloyati',
      location: { type: 'Point', coordinates: [PIN.lng, PIN.lat] },
      locationSource: 'LINK',
      locationAccuracyM: null,
    });
    // Shahar (viloyat) va hudud (shahar/tuman) avtomatik yaratildi va stadionga biriktirildi
    const region = await db.collection('cities').findOne({ slug: 'toshkent-viloyati' });
    expect(region).toMatchObject({ name: { uz: 'Toshkent viloyati' }, isActive: true });
    expect(region?.districts).toHaveLength(1);
    expect(region?.districts[0]).toMatchObject({ name: { uz: 'Olmaliq shahri', ru: 'Алмалык' } });
    expect(venues[0]?.cityId).toEqual(region?._id);
    expect(venues[0]?.districtId).toEqual(region?.districts[0]._id);
    expect(await db.collection('pitches').countDocuments({ venueId: venues[0]?._id })).toBe(1);
  });

  it('pressing "Yes" again does not create a second venue (idempotency)', async () => {
    await owner.press('cat:onb:p:150000');
    expect(await db.collection('venues').countDocuments()).toBe(1);
  });

  it('the panel lists the venue as pending with 30%', async () => {
    const out = await owner.send(OWNER_LABEL);
    expect(buttons(out)[0]).toMatch(/^cat:v:[0-9a-f]{24}$/);
    const markup = out[0]?.payload.reply_markup?.inline_keyboard?.[0]?.[0]?.text as string;
    expect(markup).toContain('⏳ tasdiqlanmoqda · Olmaliq Arena · 50%');
  });

  it('VC-1: admin approves → owner is notified and venue becomes public', async () => {
    const out = await admin.press(reviewButtons[0] as string);
    expect(out.find((c) => c.method === 'editMessageText')?.payload.text).toContain(
      '✅ Tasdiqlandi',
    );
    const toOwner = out.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === OWNER);
    expect(toOwner[0]?.payload.text).toContain('🎉 «Olmaliq Arena» tasdiqlandi');
    expect(toOwner[0]?.payload.text).toContain('🎁 Siz — «Asoschi hamkor»! PREMIUM tarif');
    expect((await db.collection('venues').findOne())?.status).toBe('APPROVED');
  });

  it('a second review attempt is refused', async () => {
    const out = await admin.press(reviewButtons[1] as string);
    expect(out[0]?.payload.show_alert).toBe(true);
    expect((await db.collection('venues').findOne())?.status).toBe('APPROVED');
  });

  it('TZ 4.9: /premium shows the plan and extends it from the end of the trial', async () => {
    const slug = (await db.collection('venues').findOne())?.slug as string;
    expect(texts(await admin.send('/premium nope'))[0]).toContain('Foydalanish: /premium');
    expect(texts(await admin.send(`/premium ${slug}`))[0]).toMatch(
      /⭐ PREMIUM — \d\d\.\d\d\.\d{4} gacha/,
    );
    expect(texts(await admin.send(`/premium ${slug} 0`))[0]).toContain('1…366');
    await admin.send(`/premium ${slug} 30`);
    const history = (await db.collection('subscriptions').findOne())?.history as { endsAt: Date }[];
    expect(history.map((p) => p.endsAt.getTime() - (history[0]?.endsAt.getTime() ?? 0))).toEqual([
      0,
      30 * 86_400_000,
    ]);
  });

  it('a non-admin cannot use /premium', async () => {
    expect(texts(await owner.send('/premium x 30')).join()).not.toContain('PREMIUM');
    expect((await db.collection('subscriptions').findOne())?.history).toHaveLength(2);
  });

  it('/pending is empty after review', async () => {
    expect(texts(await admin.send('/pending'))).toEqual(["Ko'rib chiqiladigan stadion yo'q."]);
  });
});
