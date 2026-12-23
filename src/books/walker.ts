import { Decimal } from 'decimal.js';

// An isolated context keeps application-wide decimal.js settings out of estimates.
export const D = Decimal.clone({ precision: 80, rounding: Decimal.ROUND_HALF_EVEN });
export type Amount = string | Decimal;
export type Level = readonly [price: Amount, baseSize: Amount];
export interface OrderBook {
  bids: readonly Level[];
  asks: readonly Level[];
}
export type Side = 'buy' | 'sell';
export type Quantity = { baseQty: Amount; quoteQty?: never } | { baseQty?: never; quoteQty: Amount };
export type Order = Quantity & { side: Side; breakdown?: boolean; depth?: number };
export interface Fill {
  price: string;
  base: string;
  quote: string;
}

export function positive(value: unknown, label: string): Decimal {
  if (typeof value !== 'string' && typeof value !== 'number' && !Decimal.isDecimal(value)) {
    throw new Error(`${label} must be a positive decimal`);
  }
  if (!/^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(String(value))) {
    throw new Error(`${label} must be a positive decimal`);
  }
  const parsed = new D(value);
  if (!parsed.isFinite() || !parsed.gt(0)) throw new Error(`${label} must be a positive finite decimal`);
  return parsed;
}

export function validateOrder(order: Order) {
  if (order.side !== 'buy' && order.side !== 'sell') throw new Error('side must be buy or sell');
  if ((order.baseQty === undefined) === (order.quoteQty === undefined)) {
    throw new Error('Supply exactly one of baseQty (--qty) and quoteQty (--notional)');
  }
  if (order.depth !== undefined && (!Number.isSafeInteger(order.depth) || order.depth < 1)) {
    throw new Error('depth must be a positive integer');
  }
  return positive(order.baseQty ?? order.quoteQty, 'order quantity');
}

function sorted(levels: readonly Level[], descending: boolean, depth?: number) {
  return levels
    .map(([price, size]) => ({
      price: positive(price, 'level price'),
      size: positive(size, 'level size'),
    }))
    .sort((a, b) => (descending ? b.price.cmp(a.price) : a.price.cmp(b.price)))
    .slice(0, depth);
}

export function estimateSlippage(book: OrderBook, order: Order) {
  let remaining = validateOrder(order);
  const byBase = order.baseQty !== undefined;
  const bids = sorted(book.bids, true, order.depth);
  const asks = sorted(book.asks, false, order.depth);
  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;
  const mid = bestBid && bestAsk && bestBid.plus(bestAsk).div(2);
  const spread = bestAsk && bestBid && mid && bestAsk.minus(bestBid).times(10000).div(mid);
  const buy = order.side === 'buy';
  const best = buy ? bestAsk : bestBid;
  let filledBase = new D(0);
  let filledQuote = new D(0);
  let worst: Decimal | undefined;
  let levelsConsumed = 0;
  const breakdown: Fill[] = [];

  for (const { price, size } of buy ? asks : bids) {
    const capacity = byBase ? size : size.times(price);
    const take = D.min(remaining, capacity);
    const base = byBase ? take : take.eq(capacity) ? size : take.div(price);
    const quote = byBase ? base.times(price) : take;
    filledBase = filledBase.plus(base);
    filledQuote = filledQuote.plus(quote);
    remaining = remaining.minus(take);
    worst = price;
    levelsConsumed++;
    if (order.breakdown)
      breakdown.push({ price: price.toString(), base: base.toString(), quote: quote.toString() });
    if (remaining.isZero()) break;
  }

  // At a single price a recurring quote/price division should still return that exact VWAP.
  const vwap = worst && (best && worst.eq(best) ? worst : filledQuote.div(filledBase));
  function adverseBps(reference: Decimal | undefined) {
    if (!vwap || !reference) return null;
    const cost = buy ? vwap.minus(reference) : reference.minus(vwap);
    return cost.times(10000).div(reference).toString();
  }
  const fullyFilled = remaining.isZero();
  return {
    bestBid: bestBid?.toString() ?? null,
    bestAsk: bestAsk?.toString() ?? null,
    midPrice: mid?.toString() ?? null,
    spreadBps: spread?.toString() ?? null,
    vwap: vwap?.toString() ?? null,
    worstPrice: worst?.toString() ?? null,
    slippageVsBestBps: adverseBps(best),
    slippageVsMidBps: adverseBps(mid),
    filledBase: filledBase.toString(),
    filledQuote: filledQuote.toString(),
    unfilledBase: byBase || fullyFilled ? remaining.toString() : null,
    unfilledQuote: !byBase || fullyFilled ? remaining.toString() : null,
    levelsConsumed,
    fullyFilled,
    ...(order.breakdown ? { breakdown } : {}),
  };
}

export type Estimate = ReturnType<typeof estimateSlippage>;
