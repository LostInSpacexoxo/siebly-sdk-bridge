import { candle, type CandleReader } from '../model.js';
const intervals = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '1h': '60',
  '4h': '240',
  '1d': 'D',
} as const;
export const bybit: CandleReader = async (i, w, client) => {
  const r = await client('bybit').getKline({
    category: i.market === 'spot' ? 'spot' : 'linear',
    symbol: i.exchangeSymbol,
    interval: intervals[w.interval],
    start: w.start,
    end: w.end,
    limit: w.limit,
  });
  return r.result.list.map((v) => candle(w.interval, v[0], v[1], v[2], v[3], v[4], v[5], v[6]));
};
