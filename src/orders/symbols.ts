import { OrderKitError } from './errors.js';
import {
  exchanges,
  type ExchangeId,
  type CanonicalSymbol,
  type MarketType,
  type SymbolInput,
} from './types.js';

export function checkExchange(exchange: string): asserts exchange is ExchangeId {
  if (!exchanges.some((id) => id === exchange)) throw new OrderKitError('Unknown exchange');
}
function canonical(base: string, quote: string, market: MarketType): CanonicalSymbol {
  if (market !== 'spot' && market !== 'perp') throw new OrderKitError('Invalid market');
  if (![base, quote].every((s) => typeof s === 'string' && /^[a-z0-9]+$/i.test(s)))
    throw new OrderKitError('Invalid asset');
  const alias = (s: string) => ({ XBT: 'BTC', XDG: 'DOGE' })[s.toUpperCase()] ?? s.toUpperCase();
  if (alias(base) === alias(quote)) throw new OrderKitError('Base and quote must differ');
  return { base: alias(base), quote: alias(quote), market };
}
export function parseCanonicalSymbol(
  input: SymbolInput,
  defaultMarket: MarketType = 'spot',
): CanonicalSymbol {
  if (typeof input !== 'string') return canonical(input.base, input.quote, input.market);
  const raw = input.trim().toUpperCase();
  const perp = /^([A-Z0-9]+)-PERP$/.exec(raw);
  if (perp) return canonical(perp[1]!, 'USD', 'perp');
  const pair = /^([A-Z0-9]+)\/([A-Z0-9]+)(?::([A-Z0-9]+))?$/.exec(raw);
  if (!pair || (pair[3] && pair[2] !== pair[3]))
    throw new OrderKitError('Invalid canonical symbol or settlement currency');
  return canonical(pair[1]!, pair[2]!, pair[3] ? 'perp' : defaultMarket);
}
export function toExchangeSymbol(exchange: ExchangeId, input: SymbolInput): string {
  checkExchange(exchange);
  const { base, quote, market } = parseCanonicalSymbol(input);
  const perp = market === 'perp';
  if (perp && ['okx', 'kucoin'].includes(exchange) && quote === 'USD')
    throw new OrderKitError('USD inverse contracts are unsupported');
  const xbt = base === 'BTC' ? 'XBT' : base;
  switch (exchange) {
    case 'bitget':
      if (perp && quote !== 'USDT') throw new OrderKitError('Bitget perpetuals require USDT');
      return base + quote;
    case 'binance':
    case 'bybit':
      return base + quote;
    case 'okx':
      return base + '-' + quote + (perp ? '-SWAP' : '');
    case 'gateio':
      return base + '_' + quote;
    case 'kucoin':
      return perp ? xbt + quote + 'M' : base + '-' + quote;
    case 'coinbase':
      if (perp && quote !== 'USD' && quote !== 'USDC')
        throw new OrderKitError('Coinbase INTX requires USD or USDC');
      return perp ? coinbasePerpetual(base) : base + '-' + quote;
    case 'kraken':
      return perp ? 'PF_' + xbt + quote : base + '/' + quote;
    case 'htx':
      return perp ? base + '-' + quote : (base + quote).toLowerCase();
    case 'hyperliquid':
      if (perp && quote !== 'USD' && quote !== 'USDC')
        throw new OrderKitError('Hyperliquid perps require USD or USDC');
      return perp ? base : (base === 'BTC' || base === 'ETH' ? 'U' + base : base) + '/' + quote;
  }
}
function splitQuote(raw: string, kraken = false, extra: string[] = []): [string, string] {
  const legacy = kraken ? ['ZUSD', 'ZEUR', 'ZGBP', 'ZJPY', 'XXBT'] : [];
  for (const quote of [
    ...extra,
    'USDT',
    'USDC',
    'USD1',
    ...legacy,
    'XBT',
    'BTC',
    'ETH',
    'USD',
    'EUR',
    'GBP',
    'JPY',
  ]) {
    if (raw.endsWith(quote) && raw.length > quote.length) return [raw.slice(0, -quote.length), quote];
  }
  throw new OrderKitError('Unknown concatenated quote currency');
}
export function fromExchangeSymbol(
  exchange: ExchangeId,
  rawSymbol: string,
  market?: MarketType,
): CanonicalSymbol {
  checkExchange(exchange);
  const raw = rawSymbol.trim().toUpperCase();
  let inferred: MarketType = 'spot';
  let parts: string[];
  switch (exchange) {
    case 'binance':
    case 'bybit':
    case 'bitget':
      parts = splitQuote(raw, false, ['FDUSD', 'TUSD', 'BUSD', 'USDE', 'BNB', 'BRL', 'TRY', 'AUD']);
      inferred = market ?? 'spot';
      if (exchange === 'bitget' && inferred === 'perp' && parts[1] !== 'USDT')
        throw new OrderKitError('Bitget perpetuals require USDT');
      break;
    case 'okx':
      inferred = raw.endsWith('-SWAP') ? 'perp' : 'spot';
      parts = (inferred === 'perp' ? raw.slice(0, -5) : raw).split('-');
      break;
    case 'gateio':
      parts = raw.split('_');
      inferred = market ?? 'spot';
      break;
    case 'kucoin':
      inferred = raw.includes('-') ? 'spot' : 'perp';
      if (inferred === 'perp' && !raw.endsWith('M')) throw new OrderKitError('Invalid KuCoin contract');
      parts = inferred === 'perp' ? splitQuote(raw.slice(0, -1)) : raw.split('-');
      break;
    case 'coinbase':
      if (raw.endsWith('_USDC-PERPETUAL')) {
        inferred = 'perp';
        parts = [raw.slice(0, -'_USDC-PERPETUAL'.length), 'USDC'];
        break;
      }
      inferred = raw.endsWith('-PERP-INTX') ? 'perp' : 'spot';
      parts = inferred === 'perp' ? [raw.slice(0, -10), 'USD'] : raw.split('-');
      break;
    case 'kraken':
      inferred = raw.startsWith('PF_') ? 'perp' : 'spot';
      parts = raw.includes('/') ? raw.split('/') : splitQuote(inferred === 'perp' ? raw.slice(3) : raw, true);
      parts = parts.map((s) => (/^(XXBT|XETH|XXDG|ZUSD|ZEUR|ZGBP|ZJPY)$/.test(s) ? s.slice(1) : s));
      break;
    case 'htx':
      inferred = raw.includes('-') ? 'perp' : 'spot';
      parts = inferred === 'perp' ? raw.split('-') : splitQuote(raw);
      break;
    case 'hyperliquid':
      inferred = raw.includes('/') ? 'spot' : 'perp';
      parts = inferred === 'perp' ? [raw, 'USDC'] : raw.split('/');
      break;
  }
  if (parts.length !== 2 || (market && market !== inferred))
    throw new OrderKitError('Invalid exchange symbol or market');
  return canonical(parts[0]!, parts[1]!, inferred);
}

export function coinbasePerpetual(base: string): string {
  return base + '_USDC-PERPETUAL';
}
