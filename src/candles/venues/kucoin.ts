import { D } from '../../orders/rounding.js';
import { candle, type CandleReader, minutes } from '../model.js';
const bars = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '1hour',
  '4h': '4hour',
  '1d': '1day',
} as const;
export const kucoin: CandleReader = async (i, w, client) => {
  const symbol = i.exchangeSymbol;
  if (i.market === 'spot') {
    const r = await client('kucoinSpot').getKlines({
      symbol,
      type: bars[w.interval],
      startAt: Math.floor(w.start / 1000),
      endAt: Math.floor(w.end / 1000),
    });
    return r.data.map((v) =>
      candle(w.interval, Number(v[0]) * 1000, v[1], v[3], v[4], v[2], v[5], v[6]),
    );
  }
  const api = client('kucoinPerp');
  const [r, contract] = await Promise.all([
    api.getKlines({ symbol, granularity: minutes[w.interval], from: w.start, to: w.end }),
    api.getSymbol({ symbol }),
  ]);
  return r.data.map((v) =>
    candle(
      w.interval,
      v[0],
      v[1],
      v[2],
      v[3],
      v[4],
      new D(v[5]).times(contract.data.multiplier).toFixed(),
      v[6],
    ),
  );
};
