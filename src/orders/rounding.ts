import { OrderKitError } from './errors.js';
import { Decimal } from 'decimal.js';
import { parseCanonicalSymbol, toExchangeSymbol } from './symbols.js';
import type { InstrumentRules, Numeric, UnifiedOrderRequest } from './types.js';

export const D = Decimal.clone({ precision: 128 });
export function positive(value: unknown, label: string): Decimal {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    !/^\d*\.?\d+(e[+-]?\d+)?$/i.test(String(value))
  )
    throw new OrderKitError(label + ' must be a positive decimal');
  const n = new D(value);
  if (!n.isFinite() || !n.gt(0) || n.sd() > 32 || Math.abs(n.e) > 100)
    throw new OrderKitError('Invalid ' + label);
  return n;
}
export function exactNumber(d: Decimal): number {
  const n = d.toNumber();
  if (!Number.isFinite(n) || !d.eq(n)) throw new OrderKitError('Value exceeds numeric precision');
  return n;
}
export function roundPrice(price: Numeric, rules: InstrumentRules, side: 'buy' | 'sell' = 'buy'): string {
  const p = positive(price, 'price');
  let tick = positive(rules.tickSize, 'tickSize');
  // Hyperliquid allows integer prices or five significant digits within its decimal limit.
  if (rules.exchange === 'hyperliquid') tick = D.max(tick, D.min(1, new D(10).pow(p.e - 4)));
  for (const band of rules.tickBands ?? []) {
    if (p.gte(band.above)) tick = positive(band.tick, 'tier tick');
  }
  const units = p.div(tick);
  return positive(
    (side === 'sell' ? units.ceil() : units.floor()).mul(tick).toString(),
    'rounded price',
  ).toFixed();
}
export function roundQuantity(qty: Numeric, rules: InstrumentRules): string {
  const step = positive(rules.stepSize, 'stepSize');
  const result = positive(qty, 'quantity').div(step).floor().mul(step);
  if (!result.gt(0) || result.lt(rules.minQuantity ?? 0)) throw new OrderKitError('Below minimum quantity');
  return result.toFixed();
}
export function roundOrderToInstrument(
  order: UnifiedOrderRequest,
  rules: InstrumentRules,
): UnifiedOrderRequest {
  const symbol = parseCanonicalSymbol(order.symbol, order.market);
  if (
    rules.exchange !== order.exchange ||
    rules.market !== order.market ||
    symbol.market !== order.market ||
    rules.exchangeSymbol !== toExchangeSymbol(order.exchange, symbol)
  )
    throw new OrderKitError('Instrument rules mismatch');
  const quantity = roundQuantity(order.quantity, rules);
  const price = roundPrice(order.price, rules, order.side);
  const notional = new D(quantity).times(price);
  if (notional.lt(rules.minNotional ?? 0) || notional.lt(rules.minNotionalUsd ?? 0))
    throw new OrderKitError('Below minimum notional');
  return { ...order, quantity, price };
}
