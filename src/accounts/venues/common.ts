import {
  dec,
  D,
  positive,
  usdQuote,
  type Account,
  type Exchange,
  type Instrument,
  type Market,
  type Numeric,
  type Side,
} from '../model.js';

export const quantum = (places: Numeric) => new D(10).pow(dec(places).neg()).toFixed();
export function mid(bid?: Numeric | null, ask?: Numeric | null) {
  if (bid == null || ask == null || !dec(bid || 0).gt(0) || !dec(ask || 0).gt(0)) return undefined;
  return dec(bid).plus(ask).div(2).toFixed();
}
export const abs = (n: Numeric) => dec(n).abs().toFixed();
export const sub = (a: Numeric, b: Numeric) => dec(a).minus(b).toFixed();
export function numberArg(n: string) {
  const v = Number(n);
  if (!Number.isFinite(v) || !dec(n).eq(String(v)) || (Number.isInteger(v) && !Number.isSafeInteger(v)))
    throw new Error('SDK numeric argument exceeds supported precision');
  return v;
}
export function id(v: unknown) {
  if ((typeof v !== 'string' || !v.length) && (typeof v !== 'number' || !Number.isSafeInteger(v)))
    throw new Error('Missing or unsafe exchange identifier');
  return String(v);
}
export function side(v: string): Side {
  if (/^(buy|long|b)$/i.test(v)) return 'buy';
  if (/^(sell|short|a)$/i.test(v)) return 'sell';
  throw new Error('Invalid side');
}
interface MarketQuote {
  exchange: Exchange;
  market: Market;
  symbol: string;
  base: string;
  quote: string;
  price?: Numeric | null;
  tick?: Numeric | null;
  step?: Numeric | null;
  multiplier?: Numeric | null;
  minSize?: Numeric | null;
  minNotional?: Numeric | null;
}
export function instrument({
  exchange,
  market,
  symbol,
  base,
  quote,
  price,
  tick,
  step,
  multiplier,
  minSize,
  minNotional,
}: MarketQuote): Instrument[] {
  if (
    (market === 'perp' && !usdQuote(quote)) ||
    price == null ||
    price === '' ||
    tick == null ||
    tick === '' ||
    step == null ||
    step === '' ||
    !dec(price).gt(0) ||
    !dec(tick).gt(0) ||
    !dec(step).gt(0)
  )
    return [];
  const mult = multiplier == null || multiplier === '' ? 1 : multiplier;
  if (!dec(mult).gt(0)) return [];
  const resolvedMinSize = minSize == null || minSize === '' ? step : minSize;
  const resolvedMinNotional = minNotional == null || minNotional === '' ? 0 : minNotional;
  return [
    {
      exchange,
      market,
      symbol,
      base,
      quote,
      price: positive(price).toFixed(),
      tick: positive(tick).toFixed(),
      step: positive(step).toFixed(),
      multiplier: positive(mult).toFixed(),
      minSize: dec(resolvedMinSize).toFixed(),
      minNotional: dec(resolvedMinNotional).toFixed(),
    },
  ];
}
const optional = (n?: Numeric | null) => (n == null || n === '' ? null : dec(n).toFixed());
interface PositionInput {
  symbol: string;
  signedSize: Numeric;
  entry: Numeric | null | undefined;
  pnl?: Numeric | null;
  leverage?: Numeric | null;
  liquidation?: Numeric | null;
  mode?: string;
}
interface OrderInput {
  market: Market;
  symbol: string;
  orderId: Numeric;
  clientId?: string | null;
  direction: string;
  type: string;
  price: Numeric | null;
  quantity: Numeric;
  filled: Numeric;
  reduceOnly: boolean;
  time?: Numeric | null;
  marginMode?: 'cross' | 'isolated';
  quantityUnit?: 'base' | 'quote' | 'contracts';
}
export class Book implements Account {
  balances: Account['balances'] = [];
  positions: Account['positions'] = [];
  orders: Account['orders'] = [];
  private index: Map<string, Instrument>;
  private wallet = new Map<string, Account['balances'][number]>();
  private usdPrices = new Map<string, string>([
    ['USD', '1'],
    ['USDC', '1'],
    ['USDT', '1'],
  ]);
  constructor(
    readonly exchange: Exchange,
    readonly instruments: Instrument[],
  ) {
    this.index = new Map(instruments.map((i) => [i.market + ':' + i.symbol.toUpperCase(), i]));
    const edges = new Map<string, { asset: string; rate: string }[]>();
    const edge = (from: string, asset: string, rate: string) => {
      const list = edges.get(from) ?? [];
      list.push({ asset, rate });
      edges.set(from, list);
    };
    for (const i of instruments.filter((i) => i.market === 'spot')) {
      edge(i.quote, i.base, i.price);
      edge(i.base, i.quote, dec(1).div(positive(i.price)).toFixed());
    }
    // Breadth-first traversal prefers direct dollar quotes, then the shortest
    // conversion on this venue. A disconnected asset retains an unknown value.
    const queue = [...this.usdPrices.keys()];
    for (let n = 0; n < queue.length; n++) {
      const current = queue[n]!;
      for (const { asset, rate } of edges.get(current) ?? []) {
        if (this.usdPrices.has(asset)) continue;
        this.usdPrices.set(asset, dec(this.usdPrices.get(current)!).times(rate).toFixed());
        queue.push(asset);
      }
    }
  }
  balance(asset: string, free: Numeric, locked: Numeric) {
    if (dec(free).isZero() && dec(locked).isZero()) return;
    let balance = this.wallet.get(asset);
    if (!balance) {
      balance = { exchange: this.exchange, asset, free: '0', locked: '0', total: '0', usdValue: null };
      this.wallet.set(asset, balance);
      this.balances.push(balance);
    }
    balance.free = dec(balance.free).plus(free).toFixed();
    balance.locked = dec(balance.locked).plus(locked).toFixed();
    const total = dec(balance.free).plus(balance.locked);
    balance.total = total.toFixed();
    const price = this.usdPrices.get(asset);
    balance.usdValue = price ? total.times(price).toFixed() : null;
  }
  position({ symbol, signedSize, entry, pnl, leverage, liquidation, mode }: PositionInput) {
    const signed = dec(signedSize);
    if (signed.isZero()) return;
    const i = this.index.get('perp:' + symbol.toUpperCase());
    if (!i) throw new Error('Missing public position rules');
    const baseSize = signed.abs().times(i.multiplier);
    this.positions.push({
      exchange: this.exchange,
      symbol: i.symbol,
      base: i.base,
      side: signed.gt(0) ? 'long' : 'short',
      contracts: signed.abs().toFixed(),
      baseSize: baseSize.toFixed(),
      entryPrice: optional(entry),
      markPrice: i.price,
      notionalUsd: baseSize.times(i.price).toFixed(),
      unrealizedPnlUsd:
        optional(pnl) ??
        (entry == null || entry === ''
          ? null
          : dec(i.price).minus(entry).times(signed).times(i.multiplier).toFixed()),
      leverage: optional(leverage),
      liquidationPrice: optional(liquidation),
      mode,
    });
  }
  order({
    market,
    symbol,
    orderId,
    clientId,
    direction,
    type,
    price,
    quantity,
    filled,
    reduceOnly,
    time,
    marginMode,
    quantityUnit = market === 'spot' ? 'base' : 'contracts',
  }: OrderInput) {
    const remaining = dec(quantity).minus(filled);
    if (remaining.lt(0) || dec(filled).lt(0)) throw new Error('Invalid order quantities');
    const canonical = this.index.get(market + ':' + symbol.toUpperCase())?.symbol ?? symbol;
    this.orders.push({
      exchange: this.exchange,
      market,
      symbol: canonical,
      orderId: id(orderId),
      clientOrderId: clientId || null,
      side: side(direction),
      type,
      price: optional(price),
      quantity: dec(quantity).toFixed(),
      filled: dec(filled).toFixed(),
      remaining: remaining.toFixed(),
      quantityUnit,
      reduceOnly,
      ...(marginMode ? { marginMode } : {}),
      createdAt:
        time == null
          ? null
          : new Date(/^\d+(\.\d+)?$/.test(String(time)) ? Number(time) : time).toISOString(),
    });
  }
}
export function signed(quantity: Numeric, direction: string) {
  return dec(quantity)
    .abs()
    .times(side(direction) === 'buy' ? 1 : -1)
    .toFixed();
}
export async function pages<T>(read: (cursor?: string) => Promise<{ rows: T[]; next?: string }>) {
  const result: T[] = [],
    seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    result.push(...page.rows);
    cursor = page.next;
    if (cursor && seen.has(cursor)) throw new Error('Repeated pagination cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return result;
}
export async function numbered<T>(read: (page: number) => Promise<T[]>, limit: number) {
  const boundaries = new Set<string>();
  return pages<T>(async (cursor) => {
    const page = Number(cursor ?? 1);
    const rows = await read(page);
    if (rows.length >= limit) {
      const boundary = JSON.stringify([rows[0], rows.at(-1)]);
      if (boundaries.has(boundary)) throw new Error('Exchange repeated a full page');
      boundaries.add(boundary);
    }
    return { rows, next: rows.length >= limit ? String(page + 1) : undefined };
  });
}
export type Driver = Pick<import('../model.js').Adapter, 'markets' | 'account' | 'cancel'>;
