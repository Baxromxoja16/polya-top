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

const ADMIN_A = 920_001;
const ADMIN_B = 920_002;
const APPLICANT = 930_001;
const OWNER_LABEL = '🏟 Stadion egasiman';

/**
 * TZ VC-1 (bitta oqim): Owner bo'lmagan foydalanuvchi telefon → 4 qadamli usta orqali ariza beradi,
 * admin BITTA kartochkani tasdiqlaydi — stadion ochiladi va OWNER roli beriladi.
 */
describe('Owner application (e2e): TZ VC-1 single flow', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let sim: (id: number) => TelegramUserSim;
  let db: Connection;
  const to = (chatId: number, out: ApiCall[]) =>
    out.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === chatId);
  const roles = async (telegramId: number) =>
    (await db.collection('users').findOne({ telegramId }))?.roles;

  /** 1/4 → 4/4: nom, lokatsiya (Olmaliq), ish vaqti (tayyor tugma), narx */
  const fillWizard = async (u: TelegramUserSim, name: string) => {
    await u.send(name);
    await u.sendLocation(40.8447, 69.5983);
    await u.press('cat:onb:h:8:0');
    return u.send('150000');
  };

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      {
        MONGO_URI: infra.mongoUri,
        REDIS_URL: infra.redisUrl,
        ADMIN_TELEGRAM_IDS: `${ADMIN_A},${ADMIN_B}`,
      },
      { bot: test.bot },
    );
    sim = (id) => new TelegramUserSim(test.bot, calls, id);
    db = app.get<Connection>(getConnectionToken());
    await sim(ADMIN_A).send('/start');
    await sim(ADMIN_B).send('/start');
    await sim(ADMIN_A).send('/addcity Olmaliq | Алмалык');
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  let reviewButtons: string[] = [];

  it('asks for a phone first, then goes straight into the 4-step venue wizard', async () => {
    const u = sim(APPLICANT);
    await u.send('/start');
    const asked = await u.send(OWNER_LABEL);
    expect(texts(asked)[0]).toContain('telefon raqamingiz kerak');

    const out = await u.shareContact('998935551122');
    const t = texts(out);
    expect(t.some((x) => x.includes("Stadion egasi bo'lish uchun ariza"))).toBe(true);
    expect(t.at(-1)).toMatch(/^1\/4\. Polya nomini yozing/);
  });

  it('wizard steps are validated just like for an owner', async () => {
    expect(texts(await sim(APPLICANT).send('X'))[0]).toContain('2–60 belgi');
  });

  it('submits ONE card to every admin with all venue data', async () => {
    const out = await fillWizard(sim(APPLICANT), 'Olmaliq Arena');
    expect(texts(to(APPLICANT, out))[0]).toContain('✅ Arizangiz qabul qilindi: «Olmaliq Arena»');

    const forA = to(ADMIN_A, out);
    expect(forA).toHaveLength(1);
    const card = forA[0]?.payload.text as string;
    expect(card).toContain('Stadion egasi arizasi');
    expect(card).toContain('🏟 Olmaliq Arena');
    expect(card).toContain('🗺 Toshkent viloyati · Olmaliq shahri');
    // Orientir so'ralmaydi — hudud nomi; egasi keyin tahrirlaydi
    expect(card).toContain('📍 Olmaliq shahri, Toshkent viloyati');
    expect(card).toContain('🕒 08:00–00:00');
    expect(card).toContain("💰 150 000 so'm/soat");
    expect(card).toContain('📱 +998 93 555 11 22');
    expect(to(ADMIN_B, out)).toHaveLength(1);
    reviewButtons = buttons(forA);
    expect(reviewButtons[0]).toMatch(/^cat:ok:[0-9a-f]{24}$/);

    expect(await db.collection('venues').findOne()).toMatchObject({
      name: 'Olmaliq Arena',
      status: 'PENDING_REVIEW',
    });
    expect(await db.collection('owner_applications').countDocuments({ status: 'PENDING' })).toBe(1);
    expect(await roles(APPLICANT)).toEqual(['PLAYER']);
  });

  it('pressing the button again while pending is refused (no second wizard)', async () => {
    const out = await sim(APPLICANT).send(OWNER_LABEL);
    expect(texts(out)).toEqual(["⏳ Arizangiz ko'rib chiqilmoqda. Tasdiqlangach xabar beramiz."]);
  });

  it('a non-admin cannot approve', async () => {
    await sim(APPLICANT).press(reviewButtons[0] as string);
    expect(await roles(APPLICANT)).toEqual(['PLAYER']);
  });

  it('admin approves once: venue is public AND role OWNER is granted', async () => {
    const out = await sim(ADMIN_A).press(reviewButtons[0] as string);
    expect(out.find((c) => c.method === 'editMessageText')?.payload.text).toContain(
      '✅ Tasdiqlandi · 👤 OWNER roli berildi',
    );
    const msg = to(APPLICANT, out)[0]?.payload.text as string;
    expect(msg).toContain('🎉 Tabriklaymiz');
    expect(msg).toContain('«Olmaliq Arena» endi qidiruvda');
    expect(await roles(APPLICANT)).toEqual(['PLAYER', 'OWNER']);
    expect((await db.collection('venues').findOne())?.status).toBe('APPROVED');
    expect((await db.collection('owner_applications').findOne())?.status).toBe('APPROVED');
  });

  it('the second admin pressing later gets "already reviewed"', async () => {
    const out = await sim(ADMIN_B).press(reviewButtons[1] as string);
    expect(out[0]?.payload.show_alert).toBe(true);
    expect(await roles(APPLICANT)).toEqual(['PLAYER', 'OWNER']);
  });

  it('the new owner lands in the panel with the venue — nothing is asked again', async () => {
    const out = await sim(APPLICANT).send(OWNER_LABEL);
    expect(texts(out)[0]).toBe('🏟 Stadionlarim');
    const first = out[0]?.payload.reply_markup?.inline_keyboard?.[0]?.[0]?.text as string;
    expect(first).toContain('🟢 faol · Olmaliq Arena');
  });

  it('a rejected applicant is told and can apply again', async () => {
    const u = sim(930_002);
    await u.send('/start');
    await u.shareContact('998935551133');
    await u.send(OWNER_LABEL);
    const submitted = await fillWizard(u, 'Angren Stadium');
    const reject = buttons(to(ADMIN_A, submitted)).find((b) => b?.startsWith('cat:no:')) as string;

    const out = await sim(ADMIN_A).press(reject);
    expect(to(930_002, out)[0]?.payload.text).toContain('arizangiz rad etildi');
    expect(await roles(930_002)).toEqual(['PLAYER']);
    expect(texts(await u.send(OWNER_LABEL)).at(-1)).toMatch(/^1\/4\. Polya nomini yozing/);
  });

  it('an existing owner adding another venue is not treated as an applicant', async () => {
    const u = sim(APPLICANT);
    await u.press('cat:new');
    const out = await fillWizard(u, 'Olmaliq Arena 2');
    expect(texts(to(APPLICANT, out))[0]).toContain('✅ «Olmaliq Arena 2» yuborildi');
    expect(to(ADMIN_A, out)[0]?.payload.text).toContain('🆕 Yangi stadion — tasdiqlash kerak');
  });
});
