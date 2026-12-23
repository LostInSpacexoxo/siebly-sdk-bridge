import { orderBook } from './books/market.js';
import { createAdapters, suffixes } from './accounts/adapters.js';
import type { Instrument, OpenOrder } from './accounts/model.js';
import type { Config } from './config.js';
import { OrderKitError } from './orders/errors.js';
import { fetchInstrumentRules } from './orders/market-data.js';
import { mapOrderToSdkPayload, validateUnifiedOrder } from './orders/mappers.js';
import { D, roundOrderToInstrument } from './orders/rounding.js';
import { fromExchangeSymbol, parseCanonicalSymbol } from './orders/symbols.js';
import { credentials, sdkTransport } from './orders/transport.js';
import type { CanonicalSymbol, ExchangeId, MarketType, UnifiedOrderRequest } from './orders/types.js';

export function pairFor(symbol: string, market: MarketType) {
  const pair = parseCanonicalSymbol(symbol, market);
  if (pair.market !== market) throw new OrderKitError('Symbol conflicts with market');
  return pair;
}
export function envNames(exchange: ExchangeId) {
  return [
    ...suffixes[exchange].map((s) => exchange.toUpperCase() + '_' + s),
    ...(exchange === 'htx' ? ['HTX_ACCOUNT_ID'] : []),
  ];
}
export async function account(exchange: ExchangeId) {
  const [adapter] = createAdapters({ exchanges: [exchange] });
  if (!adapter.canRead)
    throw new OrderKitError(
      'Private reads require ' +
        (exchange === 'hyperliquid'
          ? 'HYPERLIQUID_ACCOUNT_ADDRESS'
          : envNames(exchange)
              .filter((k) => k !== 'HTX_ACCOUNT_ID')
              .join(', ')),
    );
  const instruments = await adapter.markets();
  return { adapter, instruments, data: await adapter.account(instruments) };
}

export function accountSymbol(
  exchange: ExchangeId,
  market: MarketType,
  raw: string,
  instruments: Instrument[],
): string | null {
  const instrument = instruments.find(
    (i) => i.market === market && i.symbol.toUpperCase() === raw.toUpperCase(),
  );
  let base: string, quote: string;
  if (instrument) {
    ({ base, quote } = instrument);
  } else {
    try {
      ({ base, quote } = fromExchangeSymbol(exchange, raw, market));
    } catch {
      return null;
    }
  }
  if (exchange === 'hyperliquid' && market === 'spot' && (base === 'UBTC' || base === 'UETH'))
    base = base.slice(1);
  return base.toUpperCase() + '/' + quote.toUpperCase();
}

export function matchesPair(
  exchange: ExchangeId,
  pair: CanonicalSymbol,
  row: OpenOrder,
  instruments: Instrument[],
) {
  if (row.market !== pair.market) return false;
  const quote =
    pair.market === 'perp' && ['coinbase', 'hyperliquid'].includes(exchange) && pair.quote === 'USD'
      ? 'USDC'
      : pair.quote;
  return accountSymbol(exchange, row.market, row.symbol, instruments) === pair.base + '/' + quote;
}

// Shared by every transport session in this process.
const placing = new Set<ExchangeId>();
export async function prepare(order: UnifiedOrderRequest, cfg: Config, accountId?: string) {
  validateUnifiedOrder(order);
  const pair = parseCanonicalSymbol(order.symbol, order.market);
  if (!['USD', 'USDT', 'USDC'].includes(pair.quote))
    throw new OrderKitError('USD risk check requires a USD, USDT or USDC quote');
  const rules = await fetchInstrumentRules(order.exchange, pair);
  const rounded = roundOrderToInstrument(order, rules);
  let riskPrice = new D(rounded.price);
  if (order.side === 'sell') {
    // A deeply marketable sell can execute at a better bid than the submitted limit.
    const book = await orderBook(order.exchange, pair, 1);
    if (book.bids.length) riskPrice = D.max(riskPrice, book.bids[0][0]);
  }
  const notional = new D(rounded.quantity).times(riskPrice);
  const risk = {
    referencePrice: riskPrice.toFixed(),
    notionalUsd: notional.toFixed(),
    maxNotionalUsd: cfg.maxNotionalUsd,
    withinCap: notional.lte(cfg.maxNotionalUsd),
    maxOpenOrders: cfg.maxOpenOrders,
  };
  const mapped = mapOrderToSdkPayload(rounded, { contractSize: rules.contractSize, accountId });
  return { valid: risk.withinCap, rounded, rules, risk, mapped, warnings: mapped.warnings };
}

export async function place(order: UnifiedOrderRequest, cfg: Config, confirmLive = false) {
  const live = cfg.live && confirmLive;
  const preview = await prepare(
    order,
    cfg,
    live && order.exchange === 'htx' && order.market === 'spot' ? process.env.HTX_ACCOUNT_ID : undefined,
  );
  const base = { ...preview, dryRun: !live, submitted: false };
  if (!preview.valid) return { ...base, error: 'Order exceeds maxNotionalUsd' };
  if (!live) return base;
  if (placing.has(order.exchange))
    return { ...base, error: 'A placement is already in progress on this exchange' };
  placing.add(order.exchange);
  try {
    const keys = credentials(order.exchange, order.market);
    const transport = sdkTransport(structuredClone(preview.mapped), keys);
    let openOrders: number;
    try {
      openOrders = await transport.countOpenOrders(cfg.maxOpenOrders);
    } catch {
      return { ...base, error: 'Unable to verify open orders' };
    }
    if (!Number.isSafeInteger(openOrders) || openOrders < 0 || openOrders >= cfg.maxOpenOrders)
      return { ...base, openOrders, error: 'Open-order count invalid or at maxOpenOrders' };
    try {
      return { ...base, openOrders, submitted: true, orderId: await transport.submit() };
    } catch {
      return {
        ...base,
        submitted: null,
        error: 'Submission unconfirmed. Reconcile open orders before retrying.',
      };
    }
  } catch (e) {
    return {
      ...base,
      error: e instanceof OrderKitError ? e.message : 'Unable to initialize the private SDK client',
    };
  } finally {
    placing.delete(order.exchange);
  }
}

export async function cancel(
  exchange: ExchangeId,
  pair: CanonicalSymbol,
  ids: { orderId?: string; clientOrderId?: string },
  live: boolean,
) {
  if (Boolean(ids.orderId) === Boolean(ids.clientOrderId))
    throw new OrderKitError('Supply exactly one orderId or clientOrderId');
  const result = {
    exchange,
    symbol: pair.base + '/' + pair.quote,
    market: pair.market,
    ...ids,
    dryRun: !live,
  };
  if (!live) return { ...result, cancelled: false };
  credentials(exchange, pair.market);
  const { data, adapter, instruments } = await account(exchange);
  const matches = data.orders.filter(
    (o) =>
      matchesPair(exchange, pair, o, instruments) &&
      (ids.orderId ? o.orderId === ids.orderId : o.clientOrderId === ids.clientOrderId),
  );
  if (matches.length !== 1) throw new OrderKitError('Expected one matching open order on this instrument');
  const order = matches[0];
  const assetId = instruments.find((i) => i.market === pair.market && i.symbol === order.symbol)?.assetId;
  try {
    const receipt = await adapter.cancel({ ...order, assetId });
    if (receipt !== order.orderId) throw new Error();
    return { ...result, orderId: receipt, cancelled: true };
  } catch {
    throw new OrderKitError('Cancellation unconfirmed. Reconcile open orders before retrying.');
  }
}
