import { candle, type CandleReader } from '../model.js';

export const binance: CandleReader = async (i, w, client) => {
  const api = client(i.market === 'spot' ? 'binanceSpot' : 'binancePerp');
  const rows = await api.getKlines({
    symbol: i.exchangeSymbol,
    interval: w.interval,
    limit: w.limit,
    startTime: w.start,
    endTime: w.end,
  });
  return rows.map((r) => candle(w.interval, r[0], r[1], r[2], r[3], r[4], r[5], r[7]));
};
