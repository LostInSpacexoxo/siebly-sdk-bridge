import { marketTransport } from '../market/transport.js';
import { RestClient as Gate } from 'gateio-api';
import { SpotClient as KuSpot, FuturesClient as KuPerp } from 'kucoin-api';
import { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { RestClient as Hyper } from '@siebly/hyperliquid-api';
import { SpotClient as KrSpot, DerivativesClient as KrPerp } from '@siebly/kraken-api';
import { SpotClient as HtxSpot, FuturesClient as HtxPerp } from '@siebly/htx-api';
import { MainClient, USDMClient } from 'binance';
import { RestClientV5 } from 'bybit-api';
import { RestClient as Okx } from 'okx-api';
import { RestClientV2 } from 'bitget-api';
import { exchanges, matches, type Adapter, type Exchange } from './model.js';
import { gateio } from './venues/gateio.js';
import { kucoin } from './venues/kucoin.js';
import { coinbase } from './venues/coinbase.js';
import { hyperliquid } from './venues/hyperliquid.js';
import { kraken } from './venues/kraken.js';
import { htx } from './venues/htx.js';
import { binance } from './venues/binance.js';
import { bybit } from './venues/bybit.js';
import { okx } from './venues/okx.js';
import { bitget } from './venues/bitget.js';
import type { Driver } from './venues/common.js';

type Clients = {
  gateio: [Gate];
  kucoin: [KuSpot, KuPerp];
  coinbase: [CBAdvancedTradeClient, CBAdvancedTradeGlobalClient];
  hyperliquid: [Hyper];
  kraken: [KrSpot, KrPerp];
  htx: [HtxSpot, HtxPerp];
  binance: [MainClient, USDMClient];
  bybit: [RestClientV5];
  okx: [Okx];
  bitget: [RestClientV2];
};
type MockClients<T extends readonly object[]> = { readonly [I in keyof T]: Partial<T[I]> };
type ClientOverrides = { [K in Exchange]?: MockClients<Clients[K]> };
export interface AdapterOptions {
  exchanges?: readonly Exchange[];
  clients?: ClientOverrides;
  env?: Readonly<Record<string, string | undefined>>;
}
export const suffixes: Record<Exchange, string[]> = {
  gateio: ['API_KEY', 'API_SECRET'],
  kucoin: ['API_KEY', 'API_SECRET', 'API_PASSPHRASE'],
  coinbase: ['API_KEY', 'API_SECRET'],
  hyperliquid: ['ACCOUNT_ADDRESS', 'PRIVATE_KEY'],
  kraken: ['API_KEY', 'API_SECRET', 'FUTURES_API_KEY', 'FUTURES_API_SECRET'],
  htx: ['API_KEY', 'API_SECRET'],
  binance: ['API_KEY', 'API_SECRET'],
  bybit: ['API_KEY', 'API_SECRET'],
  okx: ['API_KEY', 'API_SECRET', 'API_PASSPHRASE'],
  bitget: ['API_KEY', 'API_SECRET', 'API_PASSPHRASE'],
};
function driver(
  venue: Exchange,
  env: Readonly<Record<string, string | undefined>>,
  clients: ClientOverrides,
): Driver {
  const values = suffixes[venue].map((s) => env[venue.toUpperCase() + '_' + s]);
  const [apiKey, apiSecret, apiPass] = values;
  const opts = { apiKey, apiSecret };
  const network = { ...marketTransport, timeout: 20000 };
  // Keep the mock boundary at the SDK constructor, so every request stays typechecked.
  function client<T>(index: number, create: () => T): T {
    const injected = clients[venue] as readonly unknown[] | undefined;
    if (injected) {
      if (!injected[index]) throw new Error('Missing injected SDK client');
      return injected[index] as T;
    }
    return create();
  }
  switch (venue) {
    case 'gateio':
      return gateio(
        client(
          0,
          () =>
            new Gate(
              {
                ...opts,
                customFetchFn: (url, init) =>
                  fetch(url, {
                    ...init,
                    redirect: 'error',
                    headers: { ...init.headers, 'X-Gate-Size-Decimal': '1' },
                  }),
              },
              network,
            ),
        ),
      );
    case 'kucoin':
      return kucoin(
        client(0, () => new KuSpot({ ...opts, apiPassphrase: apiPass }, network)),
        client(1, () => new KuPerp({ ...opts, apiPassphrase: apiPass }, network)),
      );
    case 'coinbase':
      return coinbase(
        client(0, () => new CBAdvancedTradeClient(opts, network)),
        client(1, () => new CBAdvancedTradeGlobalClient(opts, network)),
      );
    case 'hyperliquid':
      return hyperliquid(
        client(0, () => new Hyper({ accountAddress: apiKey, privateKey: apiSecret }, network)),
      );
    case 'kraken':
      return kraken(
        client(0, () => new KrSpot(opts, network)),
        client(1, () => new KrPerp({ apiKey: values[2], apiSecret: values[3] }, network)),
      );
    case 'htx':
      return htx(
        client(0, () => new HtxSpot(opts, network)),
        client(1, () => new HtxPerp(opts, network)),
      );
    case 'binance':
      return binance(
        client(0, () => new MainClient({ api_key: apiKey, api_secret: apiSecret }, network)),
        client(1, () => new USDMClient({ api_key: apiKey, api_secret: apiSecret }, network)),
      );
    case 'bybit':
      return bybit(client(0, () => new RestClientV5({ key: apiKey, secret: apiSecret }, network)));
    case 'okx':
      return okx(
        client(
          0,
          () => new Okx(apiKey ? { apiKey, apiSecret: apiSecret!, apiPass: apiPass! } : undefined, network),
        ),
      );
    case 'bitget':
      return bitget(client(0, () => new RestClientV2({ ...opts, apiPass }, network)));
  }
}
export function createAdapters(options: AdapterOptions = {}): Adapter[] {
  const env = options.env ?? process.env;
  return [...new Set(options.exchanges ?? exchanges)].map((exchange) => {
    if (!exchanges.includes(exchange)) throw new Error('Unknown exchange');
    const authenticated = suffixes[exchange].every((key) =>
      Boolean(env[exchange.toUpperCase() + '_' + key]?.trim()),
    );
    const canRead =
      authenticated ||
      Boolean(options.clients?.[exchange]) ||
      (exchange === 'hyperliquid' &&
        Boolean(env.HYPERLIQUID_ACCOUNT_ADDRESS?.trim() || env.HYPERLIQUID_PRIVATE_KEY?.trim()));
    let pub: Driver | undefined, auth: Driver | undefined;
    const getPrivate = () => {
      if (!canRead) throw new Error('Missing exchange credentials');
      return (auth ??= driver(exchange, env, options.clients ?? {}));
    };
    return {
      exchange,
      authenticated,
      canRead,
      async markets(selection = {}) {
        pub ??= driver(exchange, {}, options.clients ?? {});
        return (await pub.markets(selection)).filter((i) => matches(selection, i));
      },
      account: (i) => getPrivate().account(i),
      cancel: (o) => getPrivate().cancel(o),
    };
  });
}
