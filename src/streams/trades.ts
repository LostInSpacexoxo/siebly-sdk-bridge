import { D, positive } from '../orders/rounding.js';
import { toExchangeSymbol } from '../orders/symbols.js';
import type { CanonicalSymbol, ExchangeId } from '../orders/types.js';
import type { ClientPool } from '../market/clients.js';
import { gateSettlement } from '../orders/market-data.js';

type Numeric = string | number;

export function trade(
  id: Numeric | undefined,
  price: Numeric,
  size: Numeric | undefined,
  direction: string | undefined,
  time: Numeric,
  unit: Numeric = 1,
) {
  const side = direction?.toLowerCase();
  if (id == null || id === '' || (side !== 'buy' && side !== 'sell')) throw new Error('Invalid trade');
  return {
    tradeId: String(id),
    price: positive(price, 'trade price').toFixed(),
    quantity: positive(size, 'trade quantity').times(unit).toFixed(),
    side,
    timestamp: positive(time, 'trade timestamp').toFixed(),
  };
}

export async function contractUnit(client: ClientPool, exchange: ExchangeId, pair: CanonicalSymbol) {
  if (pair.market === 'spot') return '1';
  const symbol = toExchangeSymbol(exchange, pair);
  let multiplier: Numeric | undefined;
  switch (exchange) {
    case 'gateio': {
      const row = await client('gate').getFuturesContract({
        contract: symbol,
        settle: gateSettlement(pair.quote),
      });
      if (row.type !== 'direct') throw new Error('Expected a linear contract');
      multiplier = row.quanto_multiplier;
      break;
    }
    case 'kucoin': {
      const { data } = await client('kucoinPerp').getSymbol({ symbol });
      if (data.isInverse || data.expireDate != null || data.quoteCurrency !== pair.quote)
        throw new Error('Expected a linear perpetual');
      multiplier = data.multiplier;
      break;
    }
    case 'htx': {
      const { data } = await client('htxPerp').getLinearSwapContractInfo({
        contract_code: symbol,
        business_type: 'swap',
      });
      multiplier = data.find((r) => r.contract_code === symbol)!.contract_size;
      break;
    }
    case 'okx': {
      const [row] = await client('okx').getInstruments({ instType: 'SWAP', instId: symbol });
      if (row?.ctType !== 'linear' || row.ctValCcy !== pair.base) throw new Error('Expected linear swap');
      multiplier = row.ctVal;
      break;
    }
    case 'kraken': {
      const { instruments } = await client('krakenPerp').getInstruments();
      multiplier = instruments.find(
        (r) => r.symbol.toUpperCase() === symbol && r.tradeable && r.type !== 'futures_inverse',
      )!.contractSize;
      break;
    }
    default:
      return '1';
  }
  return positive(multiplier, 'contract size').toFixed();
}

export async function recentTrades(
  client: ClientPool,
  exchange: ExchangeId,
  pair: CanonicalSymbol,
  unit: string,
) {
  const symbol = toExchangeSymbol(exchange, pair);
  const spot = pair.market === 'spot';
  const limit = 100;
  switch (exchange) {
    case 'binance': {
      const rows = await client(spot ? 'binanceSpot' : 'binancePerp').getRecentTrades({ symbol, limit });
      return rows.map((r) => trade(r.id, r.price, r.qty, r.isBuyerMaker ? 'sell' : 'buy', r.time));
    }
    case 'bybit': {
      const { result } = await client('bybit').getPublicTradingHistory({
        symbol,
        category: spot ? 'spot' : 'linear',
        limit: spot ? 60 : limit,
      });
      return result.list.map((r) => trade(r.execId, r.price, r.size, r.side, r.time));
    }
    case 'okx': {
      const rows = await client('okx').getTrades({ instId: symbol, limit });
      return rows.map((r) => trade(r.tradeId, r.px, r.sz, r.side, r.ts, unit));
    }
    case 'bitget': {
      const api = client('bitget');
      const { data } = spot
        ? await api.getSpotRecentTrades({ symbol, limit: String(limit) })
        : await api.getFuturesRecentTrades({ symbol, productType: 'USDT-FUTURES', limit: String(limit) });
      return data.map((r) => trade(r.tradeId, r.price, r.size, r.side, r.ts));
    }
    case 'gateio': {
      const api = client('gate');
      if (spot) {
        const rows = await api.getSpotTrades({ currency_pair: symbol, limit });
        return rows.map((r) => trade(r.id, r.price, r.amount, r.side, r.create_time_ms));
      }
      const rows = await api.getFuturesTrades({
        contract: symbol,
        settle: gateSettlement(pair.quote),
        limit,
      });
      return rows.map((r) =>
        trade(
          r.id,
          r.price,
          new D(r.size).abs().toFixed(),
          new D(r.size).gt(0) ? 'buy' : 'sell',
          r.create_time_ms,
          unit,
        ),
      );
    }
    case 'kucoin': {
      const millis = (ns: Numeric) => new D(ns).div(1e6).toFixed();
      if (spot) {
        const { data } = await client('kucoinSpot').getTradeHistories({ symbol });
        return data.map((r) => trade(r.sequence, r.price, r.size, r.side, millis(r.time)));
      }
      const { data } = await client('kucoinPerp').getMarketTrades({ symbol });
      // Some SDK releases type the venue's history array as a single record.
      const rows: (typeof data)[] = Array.isArray(data) ? data : [data];
      return rows.map((r) => trade(r.tradeId, r.price, r.size, r.side, millis(r.ts), unit));
    }
    case 'coinbase': {
      if (spot) {
        const { trades } = await client('coinbaseSpot').getPublicMarketTrades({ product_id: symbol, limit });
        return trades.map((r) =>
          trade(r.trade_id, r.price, r.size, r.side === 'BUY' ? 'sell' : 'buy', Date.parse(r.time)),
        );
      }
      const { trades } = await client('coinbasePerp').getLastTradesByInstrument({
        instrument_name: symbol,
        count: limit,
      });
      return trades.map((r) => trade(r.trade_id, r.price, r.amount, r.direction, r.timestamp));
    }
    case 'kraken': {
      if (spot) {
        const { result } = await client('krakenSpot').getRecentTrades({ pair: symbol, count: limit });
        const rows = Object.values(result).find(Array.isArray);
        if (!rows) throw new Error('Missing trade history');
        return rows.map(([p, q, time, side, , , id]) =>
          trade(id, p, q, side === 'b' ? 'buy' : 'sell', new D(time).times(1000).toFixed()),
        );
      }
      const { history } = await client('krakenPerp').getTradeHistory({ symbol });
      return history.map((r) =>
        trade(r.uid ?? r.trade_id, r.price, r.size, r.side, Date.parse(r.time), unit),
      );
    }
    case 'htx': {
      if (spot) {
        const { data } = await client('htxSpot').getHistoryTrades({ symbol, size: limit });
        return data.flatMap((group) =>
          group.data.map((r) => trade(r['trade-id'] ?? r.id, r.price, r.amount, r.direction, r.ts)),
        );
      }
      const { data } = await client('htxPerp').getLinearSwapTradeHistory({
        contract_code: symbol,
        size: limit,
      });
      return data.flatMap((group) =>
        group.data.map((r) => trade(r.id, r.price, r.amount, r.direction, r.ts, unit)),
      );
    }
    case 'hyperliquid': {
      const api = client('hyperliquid');
      const asset = await api.resolveAsset(symbol);
      const rows = await api.getRecentTrades({ coin: asset.canonicalName });
      return rows.map((r) => trade(r.tid, r.px, r.sz, r.side === 'B' ? 'buy' : 'sell', r.time));
    }
  }
}
