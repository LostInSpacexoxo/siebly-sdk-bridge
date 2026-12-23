import { D } from '../../orders/rounding.js';
import { candle, type CandleReader } from '../model.js';
export function contractParams(contract: string) {
  const quote = contract.split('_')[1]?.toLowerCase();
  if (quote !== 'usdt' && quote !== 'usd1') throw new Error('Unsupported Gate linear settlement');
  return { contract, settle: quote as 'usdt' | 'usd1' };
}
export const gate: CandleReader = async (i, w, client) => {
  const api = client('gate'),
    range = {
      interval: w.interval,
      from: Math.floor(w.start / 1000),
      to: Math.floor(w.end / 1000),
    };
  if (i.market === 'spot') {
    const rows = await api.getSpotCandles({ ...range, currency_pair: i.exchangeSymbol });
    return rows.map((v) =>
      candle(w.interval, Number(v[0]) * 1000, v[5], v[3], v[4], v[2], v[6], v[1]),
    );
  }
  const p = contractParams(i.exchangeSymbol);
  const [rows, contract] = await Promise.all([
    api.getFuturesCandles({ ...range, ...p }),
    api.getFuturesContract(p),
  ]);
  if (!contract.quanto_multiplier) throw new Error('Missing contract multiplier');
  const multiplier = new D(contract.quanto_multiplier);
  return rows.map((v) =>
    candle(
      w.interval,
      v.t * 1000,
      v.o,
      v.h,
      v.l,
      v.c,
      multiplier.times(String(v.v)).toFixed(),
      v.sum,
    ),
  );
};
