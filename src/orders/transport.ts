import { tracing } from '../config.js';
import { marketTransport } from '../market/transport.js';
import type { MappedSdkOrder } from './mappers.js';
import { OrderKitError } from './errors.js';
import {
  BinanceSpot,
  BinanceFutures,
  Bybit,
  Okx,
  Bitget,
  Gate,
  KuSpot,
  KuFutures,
  CoinbaseGlobal,
  Coinbase,
  KrakenSpot,
  KrakenFutures,
  HtxSpot,
  HtxFutures,
  Hyperliquid,
} from './clients.js';
import type { ExchangeId, MarketType } from './types.js';

/** Bound to one mapped order. submit returns the exchange-assigned order ID. */
export interface OrderTransport {
  countOpenOrders(cap: number): Promise<number>;
  submit(): Promise<string>;
}
const startedWithTracing = tracing();
function env(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new OrderKitError('Missing environment variable ' + name);
  return value;
}
interface Credentials {
  apiKey?: string;
  apiSecret?: string;
  apiPassphrase?: string;
  privateKey?: string;
  accountAddress?: string;
  accountId?: string;
}
export function credentials(exchange: ExchangeId, market: MarketType): Credentials {
  if (startedWithTracing || tracing())
    throw new OrderKitError('Disable SDK HTTP tracing before live execution');
  if (exchange === 'hyperliquid')
    return {
      privateKey: env('HYPERLIQUID_PRIVATE_KEY'),
      accountAddress: process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
    };
  const prefix = exchange === 'kraken' && market === 'perp' ? 'KRAKEN_FUTURES' : exchange.toUpperCase();
  return {
    apiKey: env(prefix + '_API_KEY'),
    apiSecret: env(prefix + '_API_SECRET'),
    ...(['kucoin', 'okx', 'bitget'].includes(exchange) && { apiPassphrase: env(prefix + '_API_PASSPHRASE') }),
    ...(exchange === 'htx' && market === 'spot' && { accountId: env('HTX_ACCOUNT_ID') }),
  };
}
function accepted(condition: unknown): asserts condition {
  if (!condition) throw new OrderKitError('Exchange did not confirm the requested operation');
}
function id(value: unknown): string {
  accepted(
    (typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value)) ||
      (typeof value === 'number' && Number.isSafeInteger(value) && value > 0),
  );
  return String(value);
}
function count(value: number): number {
  accepted(Number.isSafeInteger(value) && value >= 0);
  return value;
}
function listLength(rows: unknown): number {
  accepted(Array.isArray(rows));
  return rows.length;
}
async function countPages(
  cap: number,
  pageSize: number,
  fetchPage: (limit: number, cursor?: string) => Promise<{ rows: unknown[]; next?: string }>,
): Promise<number> {
  const seen = new Set<string>();
  let total = 0;
  let cursor: string | undefined;
  do {
    const { rows, next } = await fetchPage(Math.min(pageSize, cap - total), cursor);
    total += listLength(rows);
    if (!next || total >= cap) return total;
    accepted(rows.length && !seen.has(next));
    seen.add(next);
    cursor = next;
  } while (true);
}
export function sdkTransport(m: MappedSdkOrder, keys: Credentials): OrderTransport {
  const network = marketTransport;
  switch (m.exchange) {
    case 'binance': {
      const options = { api_key: keys.apiKey, api_secret: keys.apiSecret };
      const spot = new BinanceSpot(options, network),
        perp = new BinanceFutures(options, network);
      return {
        async countOpenOrders(cap) {
          let n = listLength(await spot.getOpenOrders());
          if (n < cap) n += listLength(await perp.getAllOpenOrders());
          if (n < cap) n += listLength(await perp.getOpenAlgoOrders());
          return n;
        },
        submit: async () =>
          id(
            (m.market === 'spot'
              ? await spot.submitNewOrder(m.payload)
              : await perp.submitNewOrder(m.payload)
            ).orderId,
          ),
      };
    }
    case 'bybit': {
      const c = new Bybit({ key: keys.apiKey, secret: keys.apiSecret, throwExceptions: true }, network);
      return {
        async countOpenOrders(cap) {
          let total = 0;
          for (const settleCoin of [undefined, 'USDT', 'USDC']) {
            total += await countPages(cap - total, 50, async (limit, cursor) => {
              const { result } = await c.getActiveOrders({
                category: settleCoin ? 'linear' : 'spot',
                ...(settleCoin && { settleCoin }),
                openOnly: 0,
                limit,
                ...(cursor && { cursor }),
              });
              return { rows: result.list, next: result.nextPageCursor };
            });
            if (total >= cap) break;
          }
          return total;
        },
        submit: async () => id((await c.submitOrder(m.payload)).result.orderId),
      };
    }
    case 'okx': {
      const c = new Okx(
        { apiKey: keys.apiKey, apiSecret: keys.apiSecret, apiPass: keys.apiPassphrase },
        network,
      );
      return {
        async countOpenOrders(cap) {
          let n = 0;
          for (const instType of ['SPOT', 'SWAP'] as const) {
            n += await countPages(cap - n, 100, async (limit, after) => {
              const rows = await c.getOrderList({ instType, limit: String(limit), ...(after && { after }) });
              return { rows, next: rows.length === limit ? id(rows.at(-1)?.ordId) : undefined };
            });
            if (n >= cap) break;
          }
          return n;
        },
        async submit() {
          const [row] = await c.submitOrder(m.payload);
          accepted(row?.sCode === '0');
          return id(row.ordId);
        },
      };
    }
    case 'bitget': {
      const c = new Bitget(
        { apiKey: keys.apiKey, apiSecret: keys.apiSecret, apiPass: keys.apiPassphrase },
        network,
      );
      return {
        async countOpenOrders(cap) {
          let total = await countPages(cap, 100, async (limit, idLessThan) => {
            const { data: rows } = await c.getSpotOpenOrders({
              limit: String(limit),
              ...(idLessThan && { idLessThan }),
            });
            return { rows, next: rows.length === limit ? id(rows.at(-1)?.orderId) : undefined };
          });
          for (const productType of ['USDT-FUTURES', 'USDC-FUTURES'] as const) {
            for (const status of ['live', 'partially_filled'] as const) {
              if (total >= cap) return total;
              total += await countPages(cap - total, 100, async (limit, idLessThan) => {
                const { data } = await c.getFuturesOpenOrders({
                  productType,
                  status,
                  limit: String(limit),
                  ...(idLessThan && { idLessThan }),
                });
                const rows = data.entrustedList === null ? [] : data.entrustedList;
                return { rows, next: rows.length === limit ? id(data.endId) : undefined };
              });
            }
          }
          return total;
        },
        submit: async () =>
          id(
            (m.market === 'spot' ? await c.spotSubmitOrder(m.payload) : await c.futuresSubmitOrder(m.payload))
              .data.orderId,
          ),
      };
    }
    case 'gateio': {
      const c = new Gate(keys, network);
      return {
        async countOpenOrders(cap) {
          const groups = await c.getSpotOpenOrders({ account: 'spot', limit: 100 });
          let total = groups.reduce((sum, group) => sum + count(group.total), 0);
          for (const settle of ['usdt', 'usd1'] as const) {
            if (total >= cap) return total;
            const limit = Math.min(cap - total, 100);
            const length = listLength(await c.getFuturesOrders({ settle, status: 'open', limit }));
            if (length >= limit) return cap;
            total += length;
          }
          return total;
        },
        submit: async () =>
          id(
            (m.market === 'spot' ? await c.submitSpotOrder(m.payload) : await c.submitFuturesOrder(m.payload))
              .id,
          ),
      };
    }
    case 'kucoin': {
      const spot = new KuSpot(keys, network),
        perp = new KuFutures(keys, network);
      return {
        async countOpenOrders(cap) {
          const { data } = await spot.getHFActiveSymbols();
          accepted(Array.isArray(data.symbols));
          let total = 0;
          for (const symbol of data.symbols) {
            total += count((await spot.getHFActiveOrdersPaginated({ symbol, pageSize: 1 })).data.totalNum);
            if (total >= cap) return total;
          }
          for (const side of ['buy', 'sell'] as const) {
            for (const type of ['limit', 'market', 'limit_stop', 'market_stop'] as const) {
              total += count(
                (await perp.getOrders({ status: 'active', type, side, pageSize: 1 })).data.totalNum,
              );
              if (total >= cap) return total;
            }
          }
          return total;
        },
        submit: async () =>
          id(
            (m.market === 'spot' ? await spot.submitHFOrder(m.payload) : await perp.submitOrder(m.payload))
              .data.orderId,
          ),
      };
    }
    case 'coinbase': {
      const spot = new Coinbase(keys, network),
        perp = new CoinbaseGlobal(keys, network);
      return {
        async countOpenOrders(cap) {
          const page = await spot.getOrders({
            product_type: 'SPOT',
            order_status: ['OPEN', 'PENDING', 'QUEUED', 'CANCEL_QUEUED'],
            limit: Math.min(cap, 100),
          });
          accepted(typeof page.has_next === 'boolean');
          const n = page.has_next ? cap : listLength(page.orders);
          return n >= cap ? n : n + listLength(await perp.getOpenOrders({ include_isolated: true }));
        },
        async submit() {
          if (m.market === 'spot') {
            const r = await spot.submitOrder(m.payload);
            accepted(r.success);
            return id(r.success_response?.order_id);
          }
          const { order } = await perp[m.method](m.payload);
          accepted(order.order_state !== 'rejected');
          return id(order.order_id);
        },
      };
    }
    case 'kraken': {
      return {
        async countOpenOrders(cap) {
          const spot = new KrakenSpot(credentials('kraken', 'spot'), network);
          const { open } = (await spot.getOpenOrders()).result;
          accepted(open && typeof open === 'object' && !Array.isArray(open));
          const n = Object.keys(open).length;
          if (n >= cap) return n;
          const perp = new KrakenFutures(credentials('kraken', 'perp'), network);
          return n + listLength((await perp.getOpenOrders()).openOrders);
        },
        async submit() {
          if (m.market === 'spot')
            return id((await new KrakenSpot(keys, network).submitOrder(m.payload)).result.txid[0]);
          const { sendStatus } = await new KrakenFutures(keys, network).submitOrder(m.payload);
          accepted(['placed', 'partiallyFilled', 'filled'].includes(sendStatus.status));
          return id(sendStatus.order_id);
        },
      };
    }
    case 'htx': {
      const spot = new HtxSpot(keys, network),
        perp = new HtxFutures(keys, network);
      return {
        async countOpenOrders(cap) {
          const accounts = (await spot.getAccounts()).data.filter(
            (a) => a.type === 'spot' && a.state === 'working',
          );
          let n = 0;
          for (const a of accounts) {
            const size = Math.min(cap - n, 500);
            const length = listLength((await spot.getOpenOrders({ 'account-id': id(a.id), size })).data);
            if (length >= size) return cap;
            n += length;
          }
          n += count((await perp.getLinearSwapIsolatedOpenOrders()).data.total_size);
          return n >= cap ? n : n + count((await perp.getLinearSwapCrossOpenOrders()).data.total_size);
        },
        submit: async () =>
          m.market === 'spot'
            ? id((await spot.submitOrder(m.payload)).data)
            : id((await perp.submitLinearSwapIsolatedOrder(m.payload)).data.order_id_str),
      };
    }
    case 'hyperliquid': {
      const c = new Hyperliquid(keys, network);
      return {
        async countOpenOrders(cap) {
          let count = listLength(await c.getOpenOrders());
          if (count < cap) {
            for (const dex of await c.getPerpDexs()) {
              if (!dex) continue; // The default DEX also returned the spot orders above.
              count += listLength(await c.getOpenOrders({ dex: dex.name }));
              if (count >= cap) break;
            }
          }
          return count;
        },
        async submit() {
          const r = await c.submitLimitOrder(m.payload);
          accepted(r.status === 'ok');
          const status = r.response.data.statuses[0];
          accepted(status && !('error' in status));
          return id('resting' in status ? status.resting.oid : status.filled.oid);
        },
      };
    }
  }
}
