import { D } from '../orders/rounding.js';
import type { ClientPool } from '../market/clients.js';
import type { MarketType } from '../orders/types.js';

export const minutes = { '1m': 1, '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 } as const;
export type Interval = keyof typeof minutes;
export interface Instrument {
  symbol: string;
  exchangeSymbol: string;
  market: MarketType;
}
export interface Window {
  interval: Interval;
  start: number;
  end: number;
  limit: number;
}
export type CandleReader = (i: Instrument, w: Window, client: ClientPool) => Promise<Candle[]>;
function decimal(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Missing candle field');
  const n = new D(value);
  if (!n.isFinite() || n.isNegative()) throw new Error('Invalid candle field');
  return n.toFixed();
}
export function candle(
  interval: Interval,
  time: unknown,
  open: unknown,
  high: unknown,
  low: unknown,
  close: unknown,
  volume: unknown,
  quote?: unknown,
) {
  const openTime = Number(time);
  if (!Number.isSafeInteger(openTime) || openTime < 0) throw new Error('Invalid candle timestamp');
  return {
    openTime,
    closeTime: openTime + minutes[interval] * 60000 - 1,
    open: decimal(open),
    high: decimal(high),
    low: decimal(low),
    close: decimal(close),
    volume: decimal(volume),
    quoteVolume: quote == null || quote === '' ? null : decimal(quote),
  };
}
export type Candle = ReturnType<typeof candle>;
