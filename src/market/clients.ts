import { gateMarketTransport, marketTransport } from './transport.js';
import { RestClient as Gate } from 'gateio-api';
import { SpotClient as KucoinSpot, FuturesClient as KucoinPerp } from 'kucoin-api';
import { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { RestClient as Hyperliquid } from '@siebly/hyperliquid-api';
import { SpotClient as KrakenSpot, DerivativesClient as KrakenPerp } from '@siebly/kraken-api';
import { SpotClient as HtxSpot, FuturesClient as HtxPerp } from '@siebly/htx-api';
import { MainClient, USDMClient } from 'binance';
import { RestClientV5 } from 'bybit-api';
import { RestClient as Okx } from 'okx-api';
import { RestClientV2 } from 'bitget-api';

const constructors = {
  gate: Gate,
  kucoinSpot: KucoinSpot,
  kucoinPerp: KucoinPerp,
  coinbaseSpot: CBAdvancedTradeClient,
  coinbasePerp: CBAdvancedTradeGlobalClient,
  hyperliquid: Hyperliquid,
  krakenSpot: KrakenSpot,
  krakenPerp: KrakenPerp,
  htxSpot: HtxSpot,
  htxPerp: HtxPerp,
  binanceSpot: MainClient,
  binancePerp: USDMClient,
  bybit: RestClientV5,
  okx: Okx,
  bitget: RestClientV2,
};
type Clients = { [K in keyof typeof constructors]: InstanceType<(typeof constructors)[K]> };
export function clientPool(signal?: AbortSignal) {
  const cache: Partial<Clients> = {};
  return <K extends keyof Clients>(key: K): Clients[K] => {
    const existing = cache[key];
    if (existing) return existing;
    // The lookup key pairs the SDK constructor with its concrete instance type.
    const transport = signal && key === 'gate' ? gateMarketTransport : marketTransport;
    const client = new constructors[key]({}, { ...transport, signal }) as Clients[K];
    cache[key] = client;
    return client;
  };
}
export type ClientPool = ReturnType<typeof clientPool>;
