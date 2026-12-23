import { candle, type CandleReader } from '../model.js';
const spot = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1h',
  '4h': '4h',
  '1d': '1Dutc',
} as const;
const futures = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '4h': '4H',
  '1d': '1Dutc',
} as const;
export const productType = (symbol: string) => {
  if (symbol.endsWith('USDC')) return 'USDC-FUTURES' as const;
  if (symbol.endsWith('USDT')) return 'USDT-FUTURES' as const;
  throw new Error('Bitget linear contracts require USDT or USDC');
};
export const bitget: CandleReader = async (i, w, client) => {
  const api = client('bitget'),
    symbol = i.exchangeSymbol;
  const params = {
    symbol,
    limit: String(w.limit),
    startTime: String(w.start),
    endTime: String(w.end),
  };
  const r =
    i.market === 'spot'
      ? await api.getSpotCandles({ ...params, granularity: spot[w.interval] })
      : await api.getFuturesCandles({
          ...params,
          granularity: futures[w.interval],
          productType: productType(symbol),
        });
  return r.data.map((v) =>
    candle(w.interval, v[0], v[1], v[2], v[3], v[4], v[5], i.market === 'spot' ? v[7] : v[6]),
  );
};
