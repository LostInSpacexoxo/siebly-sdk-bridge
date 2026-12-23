import { clientPool } from '../market/clients.js';
import { toExchangeSymbol } from '../orders/symbols.js';
import type { CanonicalSymbol, ExchangeId } from '../orders/types.js';
import { minutes, type Interval, type Candle } from './model.js';
import { gate } from './venues/gate.js';
import { kucoin } from './venues/kucoin.js';
import { coinbase } from './venues/coinbase.js';
import { hyperliquid } from './venues/hyperliquid.js';
import { kraken } from './venues/kraken.js';
import { htx } from './venues/htx.js';
import { binance } from './venues/binance.js';
import { bybit } from './venues/bybit.js';
import { okx } from './venues/okx.js';
import { bitget } from './venues/bitget.js';

const readers = { gateio: gate, kucoin, coinbase, hyperliquid, kraken, htx, binance, bybit, okx, bitget };
const client = clientPool();
export async function candles(
  exchange: ExchangeId,
  pair: CanonicalSymbol,
  interval: Interval,
  limit: number,
) {
  const instrument = {
    symbol: pair.base + '/' + pair.quote,
    exchangeSymbol: toExchangeSymbol(exchange, pair),
    market: pair.market,
  };
  const step = minutes[interval] * 60000;
  let end = Date.now();
  const first = (Math.floor(end / step) - limit + 1) * step;
  const bars = new Map<number, Candle>();
  // All venues accept at least 100 bars. Bound each page and discard duplicate or out-of-window bars.
  while (end >= first) {
    const start = Math.max(first, (Math.floor(end / step) - 99) * step);
    const count = Math.floor((end - start) / step) + 1;
    const rows = await readers[exchange](instrument, { start, end, interval, limit: count }, client);
    for (const row of rows) if (row.openTime >= start && row.openTime <= end) bars.set(row.openTime, row);
    end = start - 1;
  }
  return {
    exchange,
    ...instrument,
    interval,
    candles: [...bars.values()].sort((a, b) => a.openTime - b.openTime),
  };
}
