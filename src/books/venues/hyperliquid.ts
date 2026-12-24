import { RestClient } from '@siebly/hyperliquid-api';
import type { BookRequest } from '../market.js';
import { snapshot, transport } from './shared.js';

export async function hyperliquid(r: BookRequest) {
  const client = new RestClient({}, { ...transport, signal: r.signal });
  const name = r.market === 'spot' ? `${r.base}/${r.quote}` : r.base;
  const asset = await client.resolveAsset(name);
  if (asset.kind !== r.market) throw new Error(`No ${r.market} book for ${name}`);
  const book = await client.getOrderBook({ coin: asset.canonicalName });
  return snapshot(r, book.coin, { bids: book.levels[0], asks: book.levels[1] }, (row) => [row.px, row.sz]);
}
