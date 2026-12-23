import { candle, type CandleReader, minutes } from '../model.js';
const bars = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '4h': '4H',
  '1d': '1Dutc',
} as const;
export const okx: CandleReader = async (i, w, client) => {
  const api = client('okx');
  const params = {
    instId: i.exchangeSymbol,
    bar: bars[w.interval],
    before: String(w.start - 1),
    after: String(w.end + 1),
    limit: String(w.limit),
  };
  const recent = w.start >= Date.now() - 1440 * minutes[w.interval] * 60000;
  const rows = recent ? await api.getCandles(params) : await api.getHistoricCandles(params);
  return rows.map((v) =>
    candle(w.interval, v[0], v[1], v[2], v[3], v[4], i.market === 'spot' ? v[5] : v[6], v[7]),
  );
};
