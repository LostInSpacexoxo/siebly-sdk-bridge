import { candle, type CandleReader, minutes } from '../model.js';
export const periods = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1h': '60min',
  '4h': '4hour',
  '1d': '1day',
} as const;
export const htx: CandleReader = async (i, w, client) => {
  const period = periods[w.interval],
    size = w.limit;
  if (i.market === 'spot') {
    // This endpoint only accepts a count back from the current bar.
    const history = Math.ceil((Date.now() - w.start) / (minutes[w.interval] * 60000)) + 1;
    const r = await client('htxSpot').getKlines({
      symbol: i.exchangeSymbol,
      period,
      size: Math.min(2000, Math.max(size, history)),
    });
    return r.data.map((v) =>
      candle(w.interval, v.id * 1000, v.open, v.high, v.low, v.close, v.amount, v.vol),
    );
  }
  const r = await client('htxPerp').getLinearSwapKlines({
    contract_code: i.exchangeSymbol,
    period,
    size,
    from: Math.floor(w.start / 1000),
    to: Math.floor(w.end / 1000),
  });
  return r.data.map((v) =>
    candle(w.interval, v.id * 1000, v.open, v.high, v.low, v.close, v.amount, v.trade_turnover),
  );
};
