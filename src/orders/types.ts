export const exchanges = [
  'gateio',
  'kucoin',
  'coinbase',
  'kraken',
  'htx',
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const;
export type ExchangeId = (typeof exchanges)[number];
export type MarketType = 'spot' | 'perp';
export interface CanonicalSymbol {
  base: string;
  quote: string;
  market: MarketType;
}
export type SymbolInput = string | CanonicalSymbol;
export type Numeric = number | string;
export interface UnifiedOrderRequest {
  exchange: ExchangeId;
  symbol: SymbolInput;
  market: MarketType;
  side: 'buy' | 'sell';
  type: 'limit';
  quantity: Numeric;
  price: Numeric;
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'POST_ONLY';
  reduceOnly?: boolean;
  clientOrderId?: string;
}
export interface InstrumentRules {
  exchange: ExchangeId;
  symbol: CanonicalSymbol;
  exchangeSymbol: string;
  market: MarketType;
  tickSize: string;
  stepSize: string;
  minQuantity?: string;
  minNotional?: string;
  tickBands?: { above: string; tick: string }[];
  /** USD floor when the venue reports a dollar minimum for a non-dollar pair. */
  minNotionalUsd?: string;
  priceDecimals?: number;
  quantityDecimals?: number;
  /** Base units represented by one linear futures contract. */
  contractSize?: string;
}
