import type { ClientPool } from '../../market/clients.js';
import { candle, type CandleReader, type Instrument } from '../model.js';

export async function spotContext(i: Instrument, client: ClientPool) {
  const [meta, contexts] = await client('hyperliquid').getSpotAssetContexts();
  const names = new Map(meta.tokens.map((t) => [t.index, t.name]));
  const pair = meta.universe.find(
    (p) => p.tokens.map((id) => names.get(id)?.toUpperCase()).join('/') === i.exchangeSymbol,
  );
  if (!pair) throw new Error('Unknown Hyperliquid spot pair: ' + i.symbol);
  return { coin: pair.name, ctx: contexts.find((c) => c.coin === pair.name) };
}
export async function perpContext(coin: string, client: ClientPool) {
  const [meta, contexts] = await client('hyperliquid').getPerpAssetContexts();
  const index = meta.universe.findIndex((p) => p.name.toUpperCase() === coin);
  const ctx = contexts[index];
  if (!ctx) throw new Error('Unknown Hyperliquid perpetual: ' + coin);
  return { coin: meta.universe[index].name, ctx };
}
export const hyperliquid: CandleReader = async (i, w, client) => {
  const { coin } =
    i.market === 'spot'
      ? await spotContext(i, client)
      : await perpContext(i.exchangeSymbol, client);
  const rows = await client('hyperliquid').getCandles({
    coin,
    interval: w.interval,
    startTime: w.start,
    endTime: w.end,
  });
  return rows.map((v) => candle(w.interval, v.t, v.o, v.h, v.l, v.c, v.v));
};
