import { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import type { BookRequest } from '../market.js';
import { snapshot, transport } from './shared.js';

export async function coinbase(r: BookRequest) {
  if (r.market === 'spot') {
    const client = new CBAdvancedTradeClient({}, { ...transport, signal: r.signal });
    const instrument = `${r.base}-${r.quote}`;
    const { pricebook } = await client.getPublicProductBook({ product_id: instrument, limit: r.depth });
    return snapshot(r, instrument, pricebook, (row) => [row.price, row.size]);
  }
  const client = new CBAdvancedTradeGlobalClient({}, { ...transport, signal: r.signal });
  const instruments = await client.getInstruments({ currency: r.quote, kind: 'future' });
  const meta = instruments.find(
    (i) =>
      i.is_active &&
      i.kind === 'future' &&
      i.settlement_period === 'perpetual' &&
      (i.instrument_type ?? i.future_type) === 'linear' &&
      i.base_currency === r.base &&
      i.quote_currency === r.quote,
  );
  if (!meta) throw new Error(`No active linear perpetual for ${r.base}/${r.quote}`);
  const depth = [1, 5, 10, 20, 50, 100, 1000, 10000].find((n) => n >= r.depth) ?? 10000;
  const book = await client.getOrderBook({ instrument_name: meta.instrument_name, depth });
  // Global Derivatives already quotes linear order amounts in the underlying coin.
  return snapshot(r, meta.instrument_name, book, (row) => row);
}
