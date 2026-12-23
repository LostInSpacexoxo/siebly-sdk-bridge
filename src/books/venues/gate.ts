import { RestClient } from 'gateio-api';
import type { BookRequest } from '../market.js';
import { multiplier, snapshot, transport } from './shared.js';

export async function gate(r: BookRequest) {
  const client = new RestClient(
    {},
    {
      ...transport,
      transformRequest(data, headers) {
        // Gate's legacy response format can truncate fractional contract counts.
        headers.set('X-Gate-Size-Decimal', '1');
        return data;
      },
    },
  );
  const instrument = `${r.base}_${r.quote}`;
  if (r.market === 'spot') {
    const book = await client.getSpotOrderBook({ currency_pair: instrument, limit: Math.min(r.depth, 1000) });
    return snapshot(r, instrument, book, (row) => row);
  }
  const params = { settle: 'usdt', contract: instrument } as const;
  const [meta, book] = await Promise.all([
    client.getFuturesContract(params),
    client.getFuturesOrderBook({ ...params, limit: Math.min(r.depth, 100) }),
  ]);
  if (meta.type !== 'direct') throw new Error(`Expected a linear contract for ${instrument}`);
  return snapshot(r, instrument, book, (row) => [row.p, row.s], multiplier(meta.quanto_multiplier));
}
