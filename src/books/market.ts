import { BinanceSpot, BinanceFutures, Bybit, Okx, Bitget } from '../orders/clients.js';
import { coinbase } from './venues/coinbase.js';
import { gate } from './venues/gate.js';
import { htx } from './venues/htx.js';
import { hyperliquid } from './venues/hyperliquid.js';
import { kraken } from './venues/kraken.js';
import { kucoin } from './venues/kucoin.js';
import { snapshot, transport } from './venues/shared.js';
import { D, positive, type OrderBook, type Level } from './walker.js';
import { toExchangeSymbol } from '../orders/symbols.js';
import type { ExchangeId, CanonicalSymbol } from '../orders/types.js';

export interface BookRequest extends CanonicalSymbol {
  depth: number;
  signal?: AbortSignal;
}
export interface VenueBook extends OrderBook {
  instrument: string;
  base: string;
  quote: string;
}

async function read(
  exchange: ExchangeId,
  pair: CanonicalSymbol,
  depth: number,
  signal?: AbortSignal,
): Promise<VenueBook> {
  const symbol = toExchangeSymbol(exchange, pair);
  const spot = pair.market === 'spot';
  const r = { ...pair, depth, signal };
  const network = { ...transport, signal };
  switch (exchange) {
    case 'gateio':
      if (!spot && pair.quote !== 'USDT') throw new Error('Unsupported Gate settlement');
      return gate(r);
    case 'kucoin':
      return kucoin(r);
    case 'coinbase':
      return coinbase({ ...r, quote: spot ? r.quote : 'USDC' });
    case 'kraken':
      return kraken(r);
    case 'htx':
      return htx(r);
    case 'hyperliquid':
      return hyperliquid({ ...r, base: symbol.split('/')[0] });
    case 'binance': {
      const client = spot ? new BinanceSpot({}, network) : new BinanceFutures({}, network);
      const limit = ([5, 10, 20, 50, 100] as const).find((n) => n >= depth) ?? 100;
      return snapshot(r, symbol, await client.getOrderBook({ symbol, limit }), (row) => row);
    }
    case 'bybit': {
      const client = new Bybit({ throwExceptions: true }, network);
      const { result } = await client.getOrderbook({
        category: spot ? 'spot' : 'linear',
        symbol,
        limit: depth,
      });
      return snapshot(r, symbol, { bids: result.b, asks: result.a }, (row) => row);
    }
    case 'okx': {
      const client = new Okx({}, network);
      const instId = symbol;
      const [book] = await client.getOrderBook({ instId, sz: String(depth) });
      let unit;
      if (!spot) {
        const [meta] = await client.getInstruments({ instType: 'SWAP', instId });
        if (meta?.ctType !== 'linear' || meta.ctValCcy !== pair.base) throw new Error('Unsupported swap');
        unit = positive(meta.ctVal, 'contract value');
      }
      return snapshot(r, symbol, book, (row) => row, unit);
    }
    case 'bitget': {
      const client = new Bitget({}, network);
      const { data } = spot
        ? await client.getSpotOrderBookDepth({ symbol, limit: String(depth) })
        : await client.getFuturesMergeDepth({
            symbol,
            productType: 'USDT-FUTURES',
            precision: 'scale0',
            limit: 'max',
          });
      return snapshot<readonly (string | number)[]>(r, symbol, data, (row) => row);
    }
  }
}

export async function orderBook(
  exchange: ExchangeId,
  pair: CanonicalSymbol,
  depth: number,
  signal?: AbortSignal,
) {
  return normalizeBook(exchange, pair, depth, await read(exchange, pair, depth, signal));
}

export function normalizeBook(exchange: ExchangeId, pair: CanonicalSymbol, depth: number, book: VenueBook) {
  function side(levels: readonly Level[], descending: boolean) {
    return levels
      .map(([price, size]) => [positive(price, 'price'), positive(size, 'quantity')] as const)
      .sort(([a], [b]) => (descending ? b.cmp(a) : a.cmp(b)))
      .slice(0, depth)
      .map(([p, q]) => [p.toFixed(), q.toFixed()] as const);
  }
  const bids = side(book.bids, true),
    asks = side(book.asks, false);
  const bid = bids[0] && new D(bids[0][0]),
    ask = asks[0] && new D(asks[0][0]);
  if (bid && ask && bid.gt(ask)) throw new Error('Crossed book');
  const midpoint = ask && bid && ask.plus(bid).div(2);
  return {
    exchange,
    symbol: pair.base + '/' + pair.quote,
    market: pair.market,
    instrument: book.instrument,
    bids,
    asks,
    midpoint: midpoint?.toFixed() ?? null,
    spreadBps: midpoint ? ask.minus(bid).times(10000).div(midpoint).toFixed() : null,
  };
}
