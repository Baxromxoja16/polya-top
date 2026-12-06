import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelegramBotService } from './telegram-bot.service.js';

/** Polling qayta ulanishi: 409 (boshqa nusxa) yoki tarmoq xatosidan keyin bot jim qolmaydi */
describe('TelegramBotService polling restart', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = () => {
    const conflict = Object.assign(new Error('409: Conflict'), { error_code: 409 });
    const start = vi.fn().mockRejectedValue(conflict);
    const bot = { start, isRunning: () => false, stop: vi.fn() };
    // biome-ignore lint/suspicious/noExplicitAny: faqat polling qismi tekshiriladi
    const service = new TelegramBotService(bot as any, {} as any, {} as any, {} as any, {} as any);
    // biome-ignore lint/suspicious/noExplicitAny: private metod
    const poll = () => (service as any).poll();
    return { service, start, poll };
  };

  it('restarts with growing delays after the polling loop fails', async () => {
    vi.useFakeTimers();
    const { start, poll } = setup();
    poll();
    await vi.advanceTimersByTimeAsync(0);
    expect(start).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(start).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(start).toHaveBeenCalledTimes(2); // 5 s

    await vi.advanceTimersByTimeAsync(10_000);
    expect(start).toHaveBeenCalledTimes(3); // 10 s
  });

  it('does not restart after shutdown', async () => {
    vi.useFakeTimers();
    const { service, start, poll } = setup();
    poll();
    await vi.advanceTimersByTimeAsync(0);
    await service.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(start).toHaveBeenCalledTimes(1);
  });
});
