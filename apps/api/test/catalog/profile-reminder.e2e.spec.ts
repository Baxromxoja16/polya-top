import { getConnectionToken } from '@nestjs/mongoose';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { FixedClock, localizedText, Money } from '@polya/shared-kernel';
import type { Connection } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegisterVenueUseCase } from '../../src/modules/catalog/application/register-venue.use-case.js';
import { VenueManagementService } from '../../src/modules/catalog/application/venue-management.service.js';
import type { VenueId } from '../../src/modules/catalog/domain/venue.js';
import { PROFILE_REMINDER, ProfileReminder } from '../../src/modules/catalog/index.js';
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

const OWNER = 1_310_001;
const DAY = 86_400_000;
/** 12:00 Toshkent vaqti (UTC+5) */
const START = new Date('2026-11-12T07:00:00Z');
const at = (days: number) => new Date(START.getTime() + days * DAY);

describe('Profile completion reminders (e2e): TZ AD-7', () => {
  let infra: Infra;
  let app: NestFastifyApplication;
  let calls: ApiCall[];
  let reminder: ProfileReminder;
  let owner: TelegramUserSim;
  let venueId: string;
  const clock = new FixedClock(START);
  const toOwner = () =>
    calls.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === OWNER);

  beforeAll(async () => {
    infra = await startInfra();
    const test = createTestBot();
    calls = test.calls;
    app = await createTestApp(
      { MONGO_URI: infra.mongoUri, REDIS_URL: infra.redisUrl },
      { bot: test.bot, clock },
    );
    reminder = app.get(ProfileReminder);
    const db = app.get<Connection>(getConnectionToken());
    const city = await app
      .get(GeographyAdminService)
      .createCity({ name: localizedText({ uz: 'Olmaliq', ru: 'Алмалык' }) });
    owner = new TelegramUserSim(test.bot, calls, OWNER);
    await owner.send('/start');
    await db.collection('users').updateOne({ telegramId: OWNER }, { $set: { roles: ['OWNER'] } });
    const ownerId = String((await db.collection('users').findOne({ telegramId: OWNER }))?._id);
    const r = await app.get(RegisterVenueUseCase).execute({
      actor: { userId: ownerId, roles: ['OWNER'], phone: '+998901140011', cityId: city.id },
      name: 'Arena',
      landmarkText: 'Markaz, bozor yonida',
      hours: OpeningHours.of(8, 0),
      pricePerHour: Money.of(150_000),
    });
    if (!r.ok) throw new Error(r.error);
    venueId = r.value.venue.id;
    await app
      .get(VenueManagementService)
      .approve({ userId: 'x', roles: ['ADMIN'], phone: null, cityId: null }, venueId as VenueId);
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([infra?.mongo.stop(), infra?.redis.stop()]);
  });

  it('nothing during the first 2 days after approval', async () => {
    clock.set(at(1));
    expect(await reminder.run()).toBe(0);
  });

  it('nothing outside 10:00–21:00 city time', async () => {
    clock.set(new Date(at(3).getTime() + 10 * 3_600_000)); // 22:00 Toshkent
    expect(await reminder.run()).toBe(0);
  });

  it('first reminder: what is missing (top 3) and a button that opens the photo step', async () => {
    clock.set(at(3));
    calls.length = 0;
    expect(await reminder.run()).toBe(1);
    const [msg] = toOwner();
    const text = String(msg?.payload.text);
    expect(text).toContain("📋 «Arena» profili 30% to'ldirilgan.");
    expect(text).toContain('• 🖼 Rasm (+20%)');
    expect(text).toContain('• 📍 Lokatsiya (+20%)');
    expect(text).toContain('• ⚽ Maydon formati va qoplamasi (+10%)');
    expect(text).not.toContain('Qulayliklar');
    expect(buttons([msg as ApiCall])).toEqual([`cat:e:photos:${venueId}`, `cat:v:${venueId}`]);
    // Tugma tahrirlash oqimini ochadi: bot rasm kutadi
    const out = await owner.press(`cat:e:photos:${venueId}`);
    expect(texts(out).join('\n').toLowerCase()).toContain('rasm');
    // Ikkinchi marta shu kunning o'zida — yo'q
    expect(await reminder.run()).toBe(0);
  });

  it('not again before 10 days pass', async () => {
    clock.set(at(12.9));
    expect(await reminder.run()).toBe(0);
  });

  it('after 10 days — again, starting from the next missing item', async () => {
    await owner.sendPhoto('arena-photo-1');
    clock.set(at(13.1));
    calls.length = 0;
    expect(await reminder.run()).toBe(1);
    const [msg] = toOwner();
    expect(String(msg?.payload.text)).toContain('profili 50%');
    expect(String(msg?.payload.text)).not.toContain('Rasm');
    expect(buttons([msg as ApiCall])[0]).toBe(`cat:e:location:${venueId}`);
  });

  it(`stops after ${PROFILE_REMINDER.maxReminders} reminders`, async () => {
    let sent = 2;
    for (let i = 2; i < 10; i++) {
      clock.set(at(3 + i * 10 + 0.1));
      sent += await reminder.run();
    }
    expect(sent).toBe(PROFILE_REMINDER.maxReminders);
  });
});
