import { FuturesClient, SpotClient } from 'kucoin-api';
import type { BookRequest } from '../market.js';
import { multiplier, snapshot, transport } from './shared.js';

export async function kucoin(r: BookRequest) {
  if (r.market === 'spot') {
    const client = new SpotClient({}, { ...transport, signal: r.signal });
    const symbol = `${r.base}-${r.quote}`;
    const book =
      r.depth <= 20
        ? await client.getOrderBookLevel20({ symbol })
        : await client.getOrderBookLevel100({ symbol });
    return snapshot(r, symbol, book.data, (row) => row);
  }
  const client = new FuturesClient({}, { ...transport, signal: r.signal });
  const symbol = `${r.base === 'BTC' ? 'XBT' : r.base}${r.quote}M`;
  const [{ data: meta }, { data: book }] = await Promise.all([
    client.getSymbol({ symbol }),
    r.depth <= 20
      ? client.getPartOrderBookLevel2Depth20({ symbol })
      : client.getPartOrderBookLevel2Depth100({ symbol }),
  ]);
  if (meta.isInverse || meta.expireDate != null || meta.quoteCurrency !== r.quote) {
    throw new Error(`Expected a linear perpetual for ${symbol}`);
  }
  return snapshot(r, symbol, book, (row) => row, multiplier(meta.multiplier));
}
