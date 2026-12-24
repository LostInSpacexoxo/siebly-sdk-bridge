import { z } from 'zod';
import { exchanges } from './orders/types.js';

const obj = z.strictObject;
const exchange = z.enum(exchanges),
  market = z.enum(['spot', 'perp']),
  side = z.enum(['buy', 'sell']);
const symbol = z
  .string()
  .max(80)
  .regex(/^[A-Za-z0-9]+\/[A-Za-z0-9]+(?::[A-Za-z0-9]+)?$/);
export const streamChannel = z.enum(['bbo', 'orderbook', 'trades']);
export const streamInput = obj({
  exchange,
  symbol,
  market: z.enum(['spot', 'linear']).default('spot'),
  channels: streamChannel.array().min(1).max(3).default(['bbo']),
  depth: z.int().min(1).max(50).default(10),
  intervalMs: z.int().min(500).max(10000).default(2000),
});
const amount = z
  .string()
  .max(80)
  .regex(/^(?!0*\.?0*$)\d*\.?\d+$/)
  .describe('Positive decimal string');
const decimal = z.string().regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i);
const nullable = decimal.nullable(),
  integer = z.int(),
  str = z.string(),
  bool = z.boolean();
const one = { exchange, symbol, market };
const many = { exchanges: exchange.array().min(1).max(10).optional(), symbol };
const depth = integer.min(1).max(100).default(20),
  interval = z.enum(['1m', '5m', '15m', '1h', '4h', '1d']);
const id = str.regex(/^[A-Za-z0-9_-]{1,128}$/);
const order = {
  ...one,
  side,
  type: z.literal('limit').default('limit'),
  price: amount,
  quantity: amount,
  timeInForce: z.enum(['GTC', 'IOC', 'FOK', 'POST_ONLY']).optional(),
  reduceOnly: bool.optional(),
  clientOrderId: id.optional(),
};
const confirmLive = bool.default(false);
const slippage = { ...many, market, side, depth };
export const batchEnvelope = obj({ orders: z.unknown().array().min(1).max(20) });
const inputs = {
  health: obj({}),
  exchanges: obj({}),
  quote: obj({ ...many, market }),
  book: obj({ ...one, depth }),
  candles: obj({ ...one, interval, limit: integer.min(1).max(500).default(100) }),
  funding: obj({ ...many, market: z.literal('perp').optional() }),
  slippage: z.union([obj({ ...slippage, quantity: amount }), obj({ ...slippage, notional: amount })]),
  round: obj(order),
  preview: obj(order),
  previewBatch: obj({ orders: obj(order).array().min(1).max(20) }),
  place: obj({ ...order, confirmLive }),
  cancel: z.union([
    obj({ ...one, confirmLive, orderId: id }),
    obj({ ...one, confirmLive, clientOrderId: id }),
  ]),
  balances: obj({ exchange }),
  positions: obj({ exchange }),
  openOrders: obj({ exchange, market: market.optional(), symbol: symbol.optional() }),
};
const mode = z.enum(['dry-run', 'live']);
const caps = obj({ maxNotionalUsd: decimal, maxOpenOrders: integer });
const warnings = str.array();
function across<T extends z.ZodType>(value: T) {
  return obj({ results: z.union([obj({ exchange, value }), obj({ exchange, error: str })]).array() });
}
const quote = obj({
  symbol,
  market,
  instrument: str,
  bid: nullable,
  ask: nullable,
  last: nullable,
  spreadBps: nullable,
});
const fund = obj({
  exchange,
  symbol,
  markPrice: nullable,
  indexPrice: nullable,
  fundingRate: nullable,
  predictedFundingRate: nullable,
  nextFundingTime: integer.nullable(),
});
const estimate = obj({
  bestBid: nullable,
  bestAsk: nullable,
  midPrice: nullable,
  spreadBps: nullable,
  vwap: nullable,
  worstPrice: nullable,
  slippageVsBestBps: nullable,
  slippageVsMidBps: nullable,
  filledBase: decimal,
  filledQuote: decimal,
  unfilledBase: nullable,
  unfilledQuote: nullable,
  levelsConsumed: integer,
  fullyFilled: bool,
});
const levels = z.tuple([decimal, decimal]).array();
const rule = obj({
  exchange,
  market,
  symbol: obj({ base: str, quote: str, market }),
  exchangeSymbol: str,
  tickSize: decimal,
  stepSize: decimal,
  minNotional: decimal.optional(),
  minQuantity: decimal.optional(),
  minNotionalUsd: decimal.optional(),
  contractSize: decimal.optional(),
  priceDecimals: integer,
  quantityDecimals: integer,
  tickBands: obj({ above: decimal, tick: decimal }).array().optional(),
});
const round = obj({
  rules: rule,
  rounded: obj(order),
  valid: bool,
  risk: caps.extend({
    referencePrice: decimal,
    notionalUsd: decimal,
    withinCap: bool,
  }),
});
const preview = round.extend({
  mapped: obj({
    exchange,
    market,
    sdkPackage: str,
    clientClass: str,
    method: str,
    payload: z
      .record(str, z.unknown())
      .describe('Venue-specific SDK arguments. Decimal amounts are serialized as strings.'),
    warnings,
  }),
  warnings,
});
const outputs = {
  health: obj({ ok: z.literal(true), mode, version: str, exchanges: exchange.array(), caps }),
  exchanges: obj({
    mode,
    caps,
    exchanges: obj({ exchange, markets: market.array(), env: str.array() }).array(),
  }),
  quote: across(quote),
  funding: across(fund),
  slippage: across(estimate).extend({ bestVenue: exchange.nullable() }),
  book: obj({ ...one, instrument: str, bids: levels, asks: levels, midpoint: nullable, spreadBps: nullable }),
  candles: obj({
    exchange,
    symbol,
    market,
    exchangeSymbol: str,
    interval,
    candles: obj({
      openTime: integer,
      closeTime: integer,
      open: decimal,
      high: decimal,
      low: decimal,
      close: decimal,
      volume: decimal,
      quoteVolume: nullable,
    }).array(),
  }),
  round,
  preview,
  previewBatch: obj({
    items: z
      .union([
        obj({ index: integer, ok: z.literal(true), preview }),
        obj({
          index: integer,
          ok: z.literal(false),
          error: obj({
            code: integer,
            message: str,
            data: z.looseObject({ kind: str }),
          }),
        }),
      ])
      .array(),
    summary: obj({
      total: integer,
      validCount: integer,
      invalidCount: integer,
      totalNotionalUsd: decimal,
      maxNotionalUsd: decimal,
      allValid: bool,
      allWithinItemCap: bool,
      aggregateWithinCap: bool,
      hyperliquidFeeDisclosure: str.nullable(),
    }),
  }),
  place: preview.extend({
    dryRun: bool,
    submitted: bool,
    orderId: str.optional(),
    openOrders: integer.optional(),
  }),
  cancel: obj({
    ...one,
    dryRun: bool,
    cancelled: bool,
    orderId: str.optional(),
    clientOrderId: str.optional(),
    warnings,
  }),
  balances: obj({
    balances: obj({
      exchange,
      asset: str,
      free: decimal,
      locked: decimal,
      total: decimal,
      usdValue: nullable,
    }).array(),
  }),
  positions: obj({
    positions: obj({
      exchange,
      symbol: str.nullable(),
      exchangeSymbol: str,
      base: str,
      side: z.enum(['long', 'short']),
      contracts: decimal,
      baseSize: decimal,
      entryPrice: nullable,
      markPrice: decimal,
      notionalUsd: decimal,
      unrealizedPnlUsd: nullable,
      leverage: nullable,
      liquidationPrice: nullable,
      mode: str.optional(),
    }).array(),
  }),
  openOrders: obj({
    orders: obj({
      exchange,
      market,
      symbol: str.nullable(),
      exchangeSymbol: str,
      orderId: str,
      clientOrderId: str.nullable(),
      side,
      type: str,
      price: nullable,
      quantity: decimal,
      filled: decimal,
      remaining: decimal,
      quantityUnit: z.enum(['base', 'quote', 'contracts']),
      reduceOnly: bool,
      createdAt: str.nullable(),
      marginMode: z.enum(['isolated', 'cross']).optional(),
    }).array(),
  }),
};
function endpoint<K extends keyof typeof inputs>(
  key: K,
  path: string,
  summary: string,
  verb: 'get' | 'post' = 'post',
) {
  return { path, summary, verb, input: inputs[key], output: outputs[key] };
}
export const methods = {
  'bridge.health': endpoint('health', '/healthz', 'Bridge version, mode and risk limits', 'get'),
  'bridge.exchanges': endpoint(
    'exchanges',
    '/v1/exchanges',
    'Enabled exchanges and credential variable names',
    'get',
  ),
  'market.quote': endpoint('quote', '/v1/market/quote', 'Compare best bids, asks and last trades'),
  'market.orderBook': endpoint(
    'book',
    '/v1/market/order-book',
    'Sorted order book with base-unit quantities',
  ),
  'market.candles': endpoint('candles', '/v1/market/candles', 'OHLCV candles in ascending time order'),
  'market.fundingRate': endpoint(
    'funding',
    '/v1/market/funding-rate',
    'Linear perpetual funding rates and prices',
  ),
  'market.estimateSlippage': endpoint(
    'slippage',
    '/v1/market/slippage',
    'Walk visible depth and compare full fills by VWAP',
  ),
  'orders.round': endpoint('round', '/v1/orders/round', 'Round a limit order to public instrument rules'),
  'orders.preview': endpoint(
    'preview',
    '/v1/orders/preview',
    'Preview rounded order, risk and SDK arguments',
  ),
  preview_orders_batch: endpoint(
    'previewBatch',
    '/v1/orders/preview-batch',
    'Preview 1–20 limit orders independently',
  ),
  'orders.place': endpoint('place', '/v1/orders/place', 'Preview or submit a confirmed limit order'),
  'orders.cancel': endpoint('cancel', '/v1/orders/cancel', 'Preview or cancel one matching open order'),
  'account.balances': endpoint('balances', '/v1/account/balances', 'Balances aggregated by asset'),
  'account.positions': endpoint('positions', '/v1/account/positions', 'Linear perpetual positions'),
  'account.openOrders': endpoint(
    'openOrders',
    '/v1/account/open-orders',
    'Open orders with optional instrument filter',
  ),
};
export type Method = keyof typeof methods;
export type Params<M extends Method> = z.output<(typeof methods)[M]['input']>;
