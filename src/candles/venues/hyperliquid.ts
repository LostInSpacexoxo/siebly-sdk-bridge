import { candle, type CandleReader } from '../model.js';

export const hyperliquid: CandleReader = async (instrument, window, client) => {
  const api = client('hyperliquid');
  const asset = await api.resolveAsset(instrument.exchangeSymbol);
  if (asset.kind !== instrument.market) throw new Error('Unexpected Hyperliquid instrument');
  const rows = await api.getCandles({
    coin: asset.canonicalName,
    interval: window.interval,
    startTime: window.start,
    endTime: window.end,
  });
  return rows.map((v) => candle(window.interval, v.t, v.o, v.h, v.l, v.c, v.v));
};
