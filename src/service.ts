import { batchEnvelope, methods, type Method, type Params } from './contracts.js';
import { type Config, version, hyperliquidNotice } from './config.js';
import { Fault, invalid } from './errors.js';
import { orderBook } from './books/market.js';
import { estimateSlippage } from './books/walker.js';
import { candles } from './candles/index.js';
import { funding, lastTrade } from './market/data.js';
import { D } from './orders/rounding.js';
import { OrderKitError } from './orders/errors.js';
import type { MappedSdkOrder } from './orders/mappers.js';
import type { ExchangeId } from './orders/types.js';
import { account, accountSymbol, cancel, envNames, matchesPair, pairFor, place, prepare } from './trading.js';

const safeError = (err: unknown) => (err instanceof OrderKitError ? err.message : 'Exchange request failed');
// Keep the SDK-native numeric arguments inside the process. The portable preview
// preserves exact decimal strings even for SDK methods that require JS numbers.
function portable<T extends { mapped: MappedSdkOrder }>(result: T) {
  const numericAmounts = ['price', 'quantity', 'size', 'limitPrice', 'amount', 'volume'];
  const payload = Object.fromEntries(
    Object.entries(result.mapped.payload).map(([key, value]) => [
      key,
      numericAmounts.includes(key) && typeof value === 'number' ? new D(value).toFixed() : value,
    ]),
  );
  return { ...result, mapped: { ...result.mapped, payload } };
}
function serviceFault(err: unknown, notice: boolean) {
  const f =
    err instanceof Fault
      ? err
      : new Fault(-32000, safeError(err), err instanceof OrderKitError ? 422 : 502, {
          kind: err instanceof OrderKitError ? 'order_validation' : 'upstream',
        });
  if (notice) f.data.warnings = [hyperliquidNotice];
  return f;
}
// Two guarded decimal operands may each have an exponent up to 100 in magnitude.
// Leave room for summing the full exponent range of 20 rounded notionals.
const BatchDecimal = D.clone({ precision: 512 });

export function service(cfg: Config) {
  const mode = cfg.live ? 'live' : 'dry-run';
  const caps = { maxNotionalUsd: cfg.maxNotionalUsd, maxOpenOrders: cfg.maxOpenOrders };
  function allowed(exchange: ExchangeId) {
    if (!cfg.enabled.includes(exchange))
      throw new Fault(-32001, 'Exchange disabled', 403, { kind: 'disabled', exchange });
  }
  async function across<T>(selected: ExchangeId[] | undefined, read: (e: ExchangeId) => Promise<T>) {
    const venues = [...new Set(selected ?? cfg.enabled)];
    venues.forEach(allowed);
    return Promise.all(
      venues.map(async (exchange) => {
        try {
          return { exchange, value: await read(exchange) };
        } catch (err) {
          return { exchange, error: safeError(err) };
        }
      }),
    );
  }
  const handlers: { [M in Method]: (args: Params<M>) => unknown } = {
    'bridge.health': () => ({ ok: true, mode, version, exchanges: cfg.enabled, caps }),
    'bridge.exchanges': () => ({
      mode,
      caps,
      exchanges: cfg.enabled.map((exchange) => ({
        exchange,
        markets: ['spot', 'perp'],
        env: envNames(exchange),
      })),
    }),
    'market.quote': async (a) => {
      const pair = pairFor(a.symbol, a.market);
      return {
        results: await across(a.exchanges, async (e) => {
          const [book, last] = await Promise.all([orderBook(e, pair, 1), lastTrade(e, pair)]);
          return {
            symbol: book.symbol,
            market: book.market,
            instrument: book.instrument,
            last,
            bid: book.bids[0]?.[0] ?? null,
            ask: book.asks[0]?.[0] ?? null,
            spreadBps: book.spreadBps,
          };
        }),
      };
    },
    'market.orderBook': (a) => orderBook(a.exchange, pairFor(a.symbol, a.market), a.depth),
    'market.candles': (a) => candles(a.exchange, pairFor(a.symbol, a.market), a.interval, a.limit),
    'market.fundingRate': async (a) => ({
      results: await across(a.exchanges, (e) => funding(e, pairFor(a.symbol, 'perp'))),
    }),
    'market.estimateSlippage': async (a) => {
      const pair = pairFor(a.symbol, a.market);
      const size = 'quantity' in a ? { baseQty: a.quantity } : { quoteQty: a.notional };
      const results = await across(a.exchanges, async (e) =>
        estimateSlippage(await orderBook(e, pair, a.depth), { ...size, side: a.side }),
      );
      const fills = results.flatMap((r) =>
        r.value?.fullyFilled && r.value.vwap ? [{ exchange: r.exchange, price: new D(r.value.vwap) }] : [],
      );
      fills.sort((x, y) => (a.side === 'buy' ? x.price.cmp(y.price) : y.price.cmp(x.price)));
      return { results, bestVenue: fills[0]?.exchange ?? null };
    },
    'orders.round': async (a) => {
      const { rules, rounded, risk, valid } = await prepare(a, cfg);
      return { rules, rounded, risk, valid };
    },
    'orders.preview': async (a) => portable(await prepare(a, cfg)),
    preview_orders_batch: async ({ orders }: { orders: unknown[] }) => {
      const items = [];
      let totalNotional = new BatchDecimal(0);
      let validCount = 0;
      let complete = true;
      let disclosure: string | null = null;
      for (const [index, order] of orders.entries()) {
        const hl =
          order != null &&
          typeof order === 'object' &&
          'exchange' in order &&
          order.exchange === 'hyperliquid';
        if (hl) disclosure = hyperliquidNotice;
        try {
          const parsed = methods['orders.preview'].input.safeParse(order);
          if (!parsed.success) throw invalid();
          allowed(parsed.data.exchange);
          const preview = portable(await prepare(parsed.data, cfg));
          items.push({ index, ok: true, preview });
          totalNotional = totalNotional.plus(preview.risk.notionalUsd);
          if (preview.valid) validCount++;
        } catch (err) {
          complete = false;
          items.push({ index, ok: false, error: serviceFault(err, hl).json() });
        }
      }
      const total = orders.length;
      return {
        items,
        summary: {
          total,
          validCount,
          invalidCount: total - validCount,
          totalNotionalUsd: totalNotional.toFixed(),
          maxNotionalUsd: cfg.maxNotionalUsd,
          allValid: validCount === total,
          allWithinItemCap: validCount === total,
          aggregateWithinCap: complete && totalNotional.lte(cfg.maxNotionalUsd),
          hyperliquidFeeDisclosure: disclosure,
        },
      };
    },
    'orders.place': async ({ confirmLive, ...order }) => {
      const result = await place(order, cfg, confirmLive);
      if ('error' in result)
        throw new Fault(-32003, result.error, 409, {
          kind: 'placement',
          submitted: result.submitted,
          dryRun: result.dryRun,
          risk: result.risk,
          ...('openOrders' in result && { openOrders: result.openOrders }),
        });
      return portable(result);
    },
    'orders.cancel': async (a) => ({
      ...(await cancel(
        a.exchange,
        pairFor(a.symbol, a.market),
        'orderId' in a ? { orderId: a.orderId } : { clientOrderId: a.clientOrderId },
        cfg.live && a.confirmLive,
      )),
      warnings: a.exchange === 'hyperliquid' ? [hyperliquidNotice] : [],
    }),
    'account.balances': async (a) => ({ balances: (await account(a.exchange)).data.balances }),
    'account.positions': async (a) => {
      const { data, instruments } = await account(a.exchange);
      return {
        positions: data.positions.map((p) => ({
          ...p,
          exchangeSymbol: p.symbol,
          symbol: accountSymbol(a.exchange, 'perp', p.symbol, instruments),
        })),
      };
    },
    'account.openOrders': async (a) => {
      const { data, instruments } = await account(a.exchange);
      return {
        orders: data.orders
          .filter(
            (o) =>
              (!a.market || o.market === a.market) &&
              (!a.symbol || matchesPair(a.exchange, pairFor(a.symbol, o.market), o, instruments)),
          )
          .map((o) => ({
            ...o,
            exchangeSymbol: o.symbol,
            symbol: accountSymbol(a.exchange, o.market, o.symbol, instruments),
          })),
      };
    },
  };
  return async function dispatch(name: string, input: unknown): Promise<unknown> {
    if (!Object.hasOwn(methods, name))
      throw new Fault(-32601, 'Method not found', 404, { kind: 'unknown_method' });
    const method = name as Method;
    const notice =
      ['orders.preview', 'orders.place', 'orders.cancel'].includes(name) &&
      typeof input === 'object' &&
      input !== null &&
      'exchange' in input &&
      input.exchange === 'hyperliquid';
    try {
      // Malformed legs are reported in place. Only the envelope fails the batch.
      const schema = method === 'preview_orders_batch' ? batchEnvelope : methods[method].input;
      const args = schema.safeParse(input);
      if (!args.success) throw invalid();
      if ('exchange' in args.data) allowed(args.data.exchange);
      if ('confirmLive' in args.data && args.data.confirmLive && !cfg.live)
        throw new Fault(-32002, 'Live confirmation requires --live', 409, { kind: 'dry_run' });
      // The registry above pairs each handler with the same method's parsed input.
      const handler = handlers[method] as (a: typeof args.data) => unknown;
      return await handler(args.data);
    } catch (err) {
      throw serviceFault(err, notice);
    }
  };
}
export type Dispatch = ReturnType<typeof service>;
