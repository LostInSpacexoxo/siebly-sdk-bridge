import { Decimal } from 'decimal.js';
import { clientPool } from './clients.js';
import { coinbasePerpetual, toExchangeSymbol } from '../orders/symbols.js';
import { gateSettlement } from '../orders/market-data.js';
import type { CanonicalSymbol, ExchangeId } from '../orders/types.js';

const client = clientPool();
function decimal(value: unknown): string | null {
  if (value == null || value === '') return null;
  const n = new Decimal(String(value));
  if (!n.isFinite()) throw new Error('Invalid market data');
  return n.toFixed();
}

export async function lastTrade(exchange: ExchangeId, pair: CanonicalSymbol) {
  const symbol = toExchangeSymbol(exchange, pair),
    spot = pair.market === 'spot';
  switch (exchange) {
    case 'binance':
      return decimal(
        (await client(spot ? 'binanceSpot' : 'binancePerp').get24hrChangeStatistics({ symbol })).lastPrice,
      );
    case 'bybit':
      return decimal(
        (spot
          ? await client('bybit').getTickers({ category: 'spot', symbol })
          : await client('bybit').getTickers({ category: 'linear', symbol })
        ).result.list[0]?.lastPrice,
      );
    case 'okx':
      return decimal((await client('okx').getTicker({ instId: symbol }))[0]?.last);
    case 'bitget':
      return decimal(
        (spot
          ? await client('bitget').getSpotTicker({ symbol })
          : await client('bitget').getFuturesTicker({ symbol, productType: 'USDT-FUTURES' })
        ).data[0]?.lastPr,
      );
    case 'gateio':
      return decimal(
        (spot
          ? await client('gate').getSpotTicker({ currency_pair: symbol })
          : await client('gate').getFuturesTickers({
              contract: symbol,
              settle: gateSettlement(pair.quote),
            }))[0]?.last,
      );
    case 'kucoin':
      return decimal(
        spot
          ? (await client('kucoinSpot').get24hrStats({ symbol })).data.last
          : (await client('kucoinPerp').getSymbol({ symbol })).data.lastTradePrice,
      );
    case 'coinbase':
      return decimal(
        spot
          ? (await client('coinbaseSpot').getPublicProduct({ product_id: symbol })).price
          : (await client('coinbasePerp').getTicker({ instrument_name: coinbasePerpetual(pair.base) }))
              .last_price,
      );
    case 'kraken':
      return decimal(
        spot
          ? Object.values((await client('krakenSpot').getTicker({ pair: symbol })).result)[0]?.c[0]
          : (await client('krakenPerp').getTicker({ symbol })).ticker.last,
      );
    case 'htx':
      return decimal(
        (spot
          ? await client('htxSpot').getTicker({ symbol })
          : await client('htxPerp').getLinearSwapTicker({ contract_code: symbol })
        ).tick.close,
      );
    case 'hyperliquid': {
      const api = client('hyperliquid');
      const asset = await api.resolveAsset(symbol);
      const trades = await api.getRecentTrades({ coin: asset.canonicalName });
      return decimal(trades.sort((a, b) => b.time - a.time)[0]?.px);
    }
  }
}

export async function funding(exchange: ExchangeId, pair: CanonicalSymbol) {
  const symbol = toExchangeSymbol(exchange, pair);
  function result(mark: unknown, index: unknown, current: unknown, next?: unknown, predicted?: unknown) {
    return {
      exchange,
      symbol: pair.base + '/' + pair.quote,
      markPrice: decimal(mark),
      indexPrice: decimal(index),
      fundingRate: decimal(current),
      predictedFundingRate: decimal(predicted),
      nextFundingTime: next ? Number(next) : null,
    };
  }
  switch (exchange) {
    case 'binance': {
      const v = await client('binancePerp').getMarkPrice({ symbol });
      return result(v.markPrice, v.indexPrice, v.lastFundingRate, v.nextFundingTime);
    }
    case 'bybit': {
      const [v] = (await client('bybit').getTickers({ category: 'linear', symbol })).result.list;
      return result(v.markPrice, v.indexPrice, v.fundingRate, v.nextFundingTime);
    }
    case 'okx': {
      const api = client('okx'),
        instId = symbol;
      const [[m], [i], [f]] = await Promise.all([
        api.getMarkPrice({ instType: 'SWAP', instId }),
        api.getIndexTickers({ instId: symbol.replace(/-SWAP$/, '') }),
        api.getFundingRate({ instId }),
      ]);
      return result(m.markPx, i.idxPx, f.fundingRate, f.fundingTime, f.nextFundingRate);
    }
    case 'bitget': {
      const api = client('bitget'),
        params = { symbol, productType: 'USDT-FUTURES' } as const;
      const [
        {
          data: [p],
        },
        {
          data: [f],
        },
      ] = await Promise.all([api.getFuturesSymbolPrice(params), api.getFuturesCurrentFundingRate(params)]);
      return result(p.markPrice, p.indexPrice, f.fundingRate, f.nextUpdate);
    }
    case 'gateio': {
      const v = await client('gate').getFuturesContract({
        contract: symbol,
        settle: gateSettlement(pair.quote),
      });
      return result(
        v.mark_price,
        v.index_price,
        v.funding_rate,
        v.funding_next_apply && v.funding_next_apply * 1000,
        v.funding_rate_indicative,
      );
    }
    case 'kucoin': {
      const { data: v } = await client('kucoinPerp').getSymbol({ symbol });
      return result(
        v.markPrice,
        v.indexPrice,
        v.fundingFeeRate,
        'nextFundingRateDateTime' in v
          ? v.nextFundingRateDateTime
          : v.effectiveFundingRateCycleStartTime &&
              v.currentFundingRateGranularity &&
              v.effectiveFundingRateCycleStartTime + v.currentFundingRateGranularity,
        v.predictedFundingFeeRate,
      );
    }
    case 'coinbase': {
      const v = await client('coinbasePerp').getTicker({ instrument_name: coinbasePerpetual(pair.base) });
      return result(v.mark_price, v.index_price, v.current_funding);
    }
    case 'kraken': {
      const { ticker: v } = await client('krakenPerp').getTicker({ symbol });
      const rate = (n?: number) => (n == null || !v.indexPrice ? null : new Decimal(n).div(v.indexPrice));
      return result(v.markPrice, v.indexPrice, rate(v.fundingRate), null, rate(v.fundingRatePrediction));
    }
    case 'htx': {
      const api = client('htxPerp'),
        params = { contract_code: symbol };
      const [p, i, f] = await Promise.all([
        api.getLinearSwapMarkKlines({ ...params, period: '1min', size: 1 }),
        api.getLinearSwapIndexPrice(params),
        api.getLinearSwapFundingRate(params),
      ]);
      return result(
        p.data[0].close,
        i.data[0].index_price,
        f.data.funding_rate,
        f.data.funding_time,
        f.data.estimated_rate,
      );
    }
    case 'hyperliquid': {
      const [meta, contexts] = await client('hyperliquid').getPerpAssetContexts();
      const v = contexts[meta.universe.findIndex((p) => p.name.toUpperCase() === symbol)];
      return result(v.markPx, v.oraclePx, v.funding);
    }
  }
}
