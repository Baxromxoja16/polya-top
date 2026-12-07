import { addDays, daysBetween, type LocalDate, zonedParts, zonedToUtc } from '@polya/shared-kernel';

/** Frontend TZ 3: davr ko'pi bilan 366 kun, standart — oxirgi 30 kun */
export const MAX_PERIOD_DAYS = 366;
export const DEFAULT_PERIOD_DAYS = 30;
export const DEFAULT_TIME_ZONE = 'Asia/Tashkent';

export class InvalidPeriodError extends Error {
  override readonly name = 'InvalidPeriodError';
}

/** Shahar zonasidagi kunlar (ikkalasi ham kiradi) va ularning UTC chegaralari `[start, end)` */
export interface Period {
  from: LocalDate;
  to: LocalDate;
  timeZone: string;
  start: Date;
  end: Date;
  days: number;
}

export const today = (now: Date, timeZone: string): LocalDate => zonedParts(now, timeZone).date;

export function makePeriod(from: LocalDate, to: LocalDate, timeZone: string): Period {
  let days: number;
  try {
    days = daysBetween(from, to) + 1;
  } catch {
    throw new InvalidPeriodError('Date does not exist');
  }
  if (days < 1) throw new InvalidPeriodError('`from` must not be after `to`');
  if (days > MAX_PERIOD_DAYS) {
    throw new InvalidPeriodError(`Period is limited to ${MAX_PERIOD_DAYS} days`);
  }
  return {
    from,
    to,
    timeZone,
    start: zonedToUtc(from, 0, timeZone),
    end: zonedToUtc(addDays(to, 1), 0, timeZone),
    days,
  };
}

/** `from`/`to` berilmasa — bugun bilan tugaydigan 30 kun; bittasi berilsa — ikkinchisi shundan */
export function resolvePeriod(
  input: { from?: string | undefined; to?: string | undefined },
  now: Date,
  timeZone: string,
): Period {
  try {
    const to =
      input.to ??
      (input.from ? addDays(input.from, DEFAULT_PERIOD_DAYS - 1) : today(now, timeZone));
    const from = input.from ?? addDays(to, -(DEFAULT_PERIOD_DAYS - 1));
    return makePeriod(from, to, timeZone);
  } catch (error) {
    if (error instanceof InvalidPeriodError) throw error;
    throw new InvalidPeriodError('Date does not exist');
  }
}

/** Solishtirish uchun: shu uzunlikdagi oldingi davr */
export function previousPeriod(period: Period): Period {
  const to = addDays(period.from, -1);
  return makePeriod(addDays(to, -(period.days - 1)), to, period.timeZone);
}

/** Davrning barcha kunlari — grafikda bo'sh kunlar ham 0 bilan chiqadi */
export function daysOf(period: Period): LocalDate[] {
  return Array.from({ length: period.days }, (_, i) => addDays(period.from, i));
}
