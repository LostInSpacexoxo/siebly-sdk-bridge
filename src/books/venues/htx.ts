import { FuturesClient, SpotClient } from '@siebly/htx-api';
import type { BookRequest } from '../market.js';
import { multiplier, snapshot, transport } from './shared.js';

export async function htx(r: BookRequest) {
  if (r.market === 'spot') {
    const client = new SpotClient({}, { ...transport, signal: r.signal });
    const symbol = (r.base + r.quote).toLowerCase();
    // With step0, omitting depth requests the 150-level unaggregated snapshot.
    const { tick } = await client.getMarketDepth({ symbol, type: 'step0' });
    return snapshot(r, symbol, tick, (row) => row);
  }
  const client = new FuturesClient({}, { ...transport, signal: r.signal });
  const contract_code = `${r.base}-${r.quote}`;
  const [{ data }, { tick }] = await Promise.all([
    client.getLinearSwapContractInfo({ contract_code, business_type: 'swap' }),
    client.getLinearSwapMarketDepth({ contract_code, type: 'step0' }),
  ]);
  const meta = data.find((i) => i.contract_code === contract_code);
  if (!meta) throw new Error(`No linear swap for ${contract_code}`);
  return snapshot(r, contract_code, tick, (row) => row, multiplier(meta.contract_size));
}
