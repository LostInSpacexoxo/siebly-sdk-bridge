import { DerivativesClient, SpotClient } from '@siebly/kraken-api';
import type { BookRequest } from '../market.js';
import { multiplier, snapshot, transport } from './shared.js';

export async function kraken(r: BookRequest) {
  const base = r.base === 'BTC' ? 'XBT' : r.base;
  if (r.market === 'spot') {
    const client = new SpotClient({}, { ...transport, signal: r.signal });
    const pair = base + r.quote;
    const { result } = await client.getOrderBook({ pair, count: Math.min(r.depth, 500) });
    const book = Object.values(result)[0];
    if (!book) throw new Error(`No spot book for ${pair}`);
    return snapshot(r, pair, book, (row) => row);
  }
  const client = new DerivativesClient({}, { ...transport, signal: r.signal });
  const symbol = `PF_${base}${r.quote}`;
  const [{ instruments }, { orderBook }] = await Promise.all([
    client.getInstruments(),
    client.getOrderbook({ symbol }),
  ]);
  const meta = instruments.find(
    (i) => i.symbol.toUpperCase() === symbol && i.tradeable && i.type !== 'futures_inverse',
  );
  if (!meta) throw new Error(`No tradable linear perpetual for ${symbol}`);
  return snapshot(r, symbol, orderBook, (row) => row, multiplier(meta.contractSize));
}
