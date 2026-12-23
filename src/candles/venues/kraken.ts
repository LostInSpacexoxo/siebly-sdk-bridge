import { candle, type CandleReader, minutes } from '../model.js';
function restPair(symbol: string) {
  return symbol
    .split('/')
    .map((asset) => (asset === 'BTC' ? 'XBT' : asset === 'DOGE' ? 'XDG' : asset))
    .join('');
}
export const kraken: CandleReader = async (i, w, client) => {
  if (i.market === 'spot') {
    const r = await client('krakenSpot').getCandles({
      pair: restPair(i.exchangeSymbol),
      interval: minutes[w.interval],
      since: Math.floor(w.start / 1000),
    });
    const rows = Object.values(r.result).find(Array.isArray);
    if (!rows) throw new Error('Missing Kraken candles');
    return rows.map((v) => candle(w.interval, v[0] * 1000, v[1], v[2], v[3], v[4], v[6]));
  }
  const r = await client('krakenPerp').getCandles({
    tickType: 'trade',
    symbol: i.exchangeSymbol,
    resolution: w.interval,
    from: Math.floor(w.start / 1000),
    to: Math.floor(w.end / 1000),
    count: w.limit,
  });
  return r.candles.map((v) =>
    candle(w.interval, v.time, v.open, v.high, v.low, v.close, v.volume),
  );
};
