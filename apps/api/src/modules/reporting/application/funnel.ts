import type { GamesDto, RequestFunnelDto } from '@polya/contracts';

/**
 * Frontend TZ 3.1: so'rovlar voronkasining xom sanoqlari (bazadan) → ulushlar bilan DTO.
 * Formulalar faqat shu yerda — hamma sahifa (umumiy, stadion, egasi, o'yinchi) bir xil hisoblaydi.
 */
export interface FunnelCounts {
  requests: number;
  confirmed: number;
  rejectedByOwner: number;
  slotTaken: number;
  expired: number;
  withdrawn: number;
  pending: number;
  cancelledByPlayer: number;
  cancelledByOwner: number;
  completed: number;
  noShow: number;
  responseMedian: number | null;
  responseP90: number | null;
}

export const EMPTY_FUNNEL: FunnelCounts = {
  requests: 0,
  confirmed: 0,
  rejectedByOwner: 0,
  slotTaken: 0,
  expired: 0,
  withdrawn: 0,
  pending: 0,
  cancelledByPlayer: 0,
  cancelledByOwner: 0,
  completed: 0,
  noShow: 0,
  responseMedian: null,
  responseP90: null,
};

/** Bir xonali aniqlik: 33.3 */
const pct = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;

const minutes = (value: number | null): number | null =>
  value === null || !Number.isFinite(value) ? null : Math.round(value * 10) / 10;

export function toFunnel(raw: Partial<FunnelCounts> | undefined): RequestFunnelDto {
  const c = { ...EMPTY_FUNNEL, ...raw };
  const decided = c.confirmed + c.rejectedByOwner + c.slotTaken;
  /** Javob kutilgan so'rovlar: hali kutilayotganlar va o'yinchi qaytarib olganlar kirmaydi */
  const awaited = c.requests - c.pending - c.withdrawn;
  return {
    requests: c.requests,
    confirmed: c.confirmed,
    rejectedByOwner: c.rejectedByOwner,
    slotTaken: c.slotTaken,
    expired: c.expired,
    withdrawn: c.withdrawn,
    pending: c.pending,
    cancelledByPlayer: c.cancelledByPlayer,
    cancelledByOwner: c.cancelledByOwner,
    completed: c.completed,
    noShow: c.noShow,
    responseRate: pct(decided, awaited),
    conversion: pct(c.confirmed, c.requests),
    ignoreRate: pct(c.expired, awaited),
    responseMinutes: { median: minutes(c.responseMedian), p90: minutes(c.responseP90) },
  };
}

export interface GamesCounts {
  total: number;
  request: number;
  manual: number;
  standing: number;
  completed: number;
  noShow: number;
  revenue: number;
}

export const EMPTY_GAMES: GamesCounts = {
  total: 0,
  request: 0,
  manual: 0,
  standing: 0,
  completed: 0,
  noShow: 0,
  revenue: 0,
};

export function toGames(raw: Partial<GamesCounts> | undefined): GamesDto {
  const c = { ...EMPTY_GAMES, ...raw };
  return {
    total: c.total,
    byOrigin: { REQUEST: c.request, MANUAL: c.manual, STANDING: c.standing },
    completed: c.completed,
    noShow: c.noShow,
    revenue: c.revenue,
  };
}
