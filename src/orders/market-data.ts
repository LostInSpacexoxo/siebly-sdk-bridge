import { marketTransport } from '../market/transport.js';
import { OrderKitError } from './errors.js';
import {
  BinanceSpot,
  BinanceFutures,
  Bybit,
  Okx,
  Bitget,
  Gate,
  KuSpot,
  KuFutures,
  CoinbaseGlobal,
  Coinbase,
  KrakenSpot,
  KrakenFutures,
  HtxSpot,
  HtxFutures,
  Hyperliquid,
} from './clients.js';
import { D, positive } from './rounding.js';
import { coinbasePerpetual, parseCanonicalSymbol, toExchangeSymbol } from './symbols.js';
import type { ExchangeId, InstrumentRules, SymbolInput } from './types.js';

function instrument(exchange: ExchangeId, input: SymbolInput) {
  const symbol = parseCanonicalSymbol(input);
  return { exchange, symbol, exchangeSymbol: toExchangeSymbol(exchange, symbol), market: symbol.market };
}
type Instrument = ReturnType<typeof instrument>;
export function gateSettlement(quote: string) {
  if (quote !== 'USDT') throw new OrderKitError('Only USDT-settled linear Gate contracts are supported');
  return 'usdt' as const;
}
function increment(decimals: number | undefined): string {
  if (decimals === undefined || !Number.isInteger(decimals) || Math.abs(decimals) > 30)
    throw new OrderKitError('Invalid instrument precision');
  return new D(10).pow(-decimals).toFixed();
}
function precisionIncrement(places: string): string {
  if (!/^\d+$/.test(places)) throw new OrderKitError('Invalid instrument precision');
  return increment(Number(places));
}
function required<T>(row: T | undefined): T {
  if (!row) throw new OrderKitError('Instrument missing in public response');
  return row;
}
const amount = (v: unknown) => positive(v, 'instrument value').toFixed();
function minima(quantity?: string | number, notional?: string | number) {
  return {
    ...(quantity == null || new D(quantity).isZero() ? {} : { minQuantity: amount(quantity) }),
    ...(notional == null || new D(notional).isZero() ? {} : { minNotional: amount(notional) }),
  };
}
function checkPair(i: Instrument, base: string, quote: string) {
  if (base.toUpperCase() !== i.symbol.base || quote.toUpperCase() !== i.symbol.quote)
    throw new OrderKitError('Exchange instrument does not match the requested base and quote');
}
async function lookup(i: Instrument) {
  const { exchange, exchangeSymbol: symbol, market } = i;
  const spot = market === 'spot';
  switch (exchange) {
    case 'binance': {
      // Preserve HTTP status on public failures (notably a regional 451).
      const options = { parseExceptions: false };
      const info = spot
        ? await new BinanceSpot(options, marketTransport).getExchangeInfo({ symbol })
        : await new BinanceFutures(options, marketTransport).getExchangeInfo();
      const row = required(info.symbols.find((r) => r.symbol === symbol));
      checkPair(i, row.baseAsset, row.quoteAsset);
      if ('contractType' in row && !['PERPETUAL', 'TRADIFI_PERPETUAL'].includes(row.contractType))
        throw new OrderKitError('Expected a perpetual contract');
      const filters = row.filters;
      const price = required(filters.find((f) => f.filterType === 'PRICE_FILTER'));
      const lot = required(filters.find((f) => f.filterType === 'LOT_SIZE'));
      const notional = filters.find((f) => f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL');
      const floor = notional && ('notional' in notional ? notional.notional : notional.minNotional);
      const stepSize = amount(lot.stepSize);
      return {
        tickSize: amount(price.tickSize),
        stepSize,
        ...minima(lot.minQty, floor),
      };
    }
    case 'bybit': {
      const client = new Bybit({ throwExceptions: true }, marketTransport);
      if (spot) {
        const { result } = await client.getInstrumentsInfo({ category: 'spot', symbol });
        const r = required(result.list.find((x) => x.symbol === symbol));
        checkPair(i, r.baseCoin, r.quoteCoin);
        // Bybit no longer enforces the deprecated spot minOrderQty.
        return {
          tickSize: amount(r.priceFilter.tickSize),
          stepSize: amount(r.lotSizeFilter.basePrecision),
          ...minima(r.lotSizeFilter.basePrecision, r.lotSizeFilter.minOrderAmt),
        };
      }
      const { result } = await client.getInstrumentsInfo({ category: 'linear', symbol });
      const r = required(
        result.list.find((x) => x.symbol === symbol && x.contractType === 'LinearPerpetual'),
      );
      checkPair(i, r.baseCoin, r.quoteCoin);
      return {
        tickSize: amount(r.priceFilter.tickSize),
        stepSize: amount(r.lotSizeFilter.qtyStep),
        ...minima(r.lotSizeFilter.minOrderQty, r.lotSizeFilter.minNotionalValue),
      };
    }
    case 'okx': {
      const rows = await new Okx({}, marketTransport).getInstruments({
        instType: spot ? 'SPOT' : 'SWAP',
        instId: symbol,
      });
      const r = required(rows.find((x) => x.instId === symbol));
      if (!spot && (r.ctType !== 'linear' || r.ctValCcy !== i.symbol.base || r.settleCcy !== i.symbol.quote))
        throw new OrderKitError('Expected an OKX linear swap with contract value in base units');
      const unit = spot ? new D(1) : positive(r.ctVal, 'contract value');
      return {
        tickSize: amount(r.tickSz),
        stepSize: unit.mul(amount(r.lotSz)).toFixed(),
        minQuantity: unit.mul(amount(r.minSz)).toFixed(),
        ...(!spot && { contractSize: unit.toFixed() }),
      };
    }
    case 'bitget': {
      const client = new Bitget({}, marketTransport);
      if (spot) {
        const { data } = await client.getSpotSymbolInfo({ symbol });
        const r = required(data.find((x) => x.symbol === symbol));
        checkPair(i, r.baseCoin, r.quoteCoin);
        const usdtQuote = i.symbol.quote === 'USDT';
        const stepSize = precisionIncrement(r.quantityPrecision);
        return {
          tickSize: precisionIncrement(r.pricePrecision),
          stepSize,
          ...minima(stepSize, usdtQuote ? r.minTradeUSDT : undefined),
          ...(!usdtQuote &&
            r.minTradeUSDT &&
            new D(r.minTradeUSDT).gt(0) && { minNotionalUsd: amount(r.minTradeUSDT) }),
        };
      }
      const { data } = await client.getFuturesContractConfig({ symbol, productType: 'USDT-FUTURES' });
      const r = required(data.find((x) => x.symbol === symbol && x.symbolType === 'perpetual'));
      checkPair(i, r.baseCoin, r.quoteCoin);
      return {
        tickSize: new D(precisionIncrement(r.pricePlace)).mul(amount(r.priceEndStep)).toFixed(),
        stepSize: amount(r.sizeMultiplier),
        ...minima(r.minTradeNum, r.minTradeUSDT),
      };
    }
    case 'gateio': {
      const client = new Gate({}, marketTransport);
      if (spot) {
        const r = await client.getSpotCurrencyPair({ currency_pair: symbol });
        return {
          tickSize: increment(r.precision),
          stepSize: increment(r.amount_precision),
          ...minima(r.min_base_amount, r.min_quote_amount),
        };
      }
      const r = await client.getFuturesContract({ settle: gateSettlement(i.symbol.quote), contract: symbol });
      if (r.type === 'inverse') throw new OrderKitError('Inverse contract');
      const contractSize = amount(r.quanto_multiplier);
      const stepSize = new D(contractSize).mul(r.enable_decimal ? required(r.order_size_min) : 1).toFixed();
      return {
        tickSize: amount(r.order_price_round),
        stepSize,
        contractSize,
        minQuantity: new D(contractSize).mul(required(r.order_size_min)).toFixed(),
      };
    }
    case 'kucoin': {
      if (spot) {
        const { data: r } = await new KuSpot({}, marketTransport).getSymbol({ symbol });
        return {
          tickSize: amount(r.priceIncrement),
          stepSize: amount(r.baseIncrement),
          ...minima(r.baseMinSize, r.minFunds),
        };
      }
      const { data: r } = await new KuFutures({}, marketTransport).getSymbol({ symbol });
      if (r.isInverse) throw new OrderKitError('Inverse contract');
      return {
        tickSize: amount(r.tickSize),
        stepSize: new D(amount(r.multiplier)).mul(amount(r.lotSize)).toFixed(),
        contractSize: amount(r.multiplier),
      };
    }
    case 'coinbase': {
      if (!spot) {
        const r = await new CoinbaseGlobal({}, marketTransport).getInstrument({
          instrument_name: coinbasePerpetual(i.symbol.base),
        });
        const bands = r.tick_size_steps;
        const tickBands = (Array.isArray(bands) ? bands : bands ? [bands] : [])
          .map((b) => ({
            above: amount(b.above_price),
            tick: amount(b.tick_size),
          }))
          .sort((a, b) => new D(a.above).cmp(b.above));
        return {
          tickSize: amount(r.tick_size),
          stepSize: amount(r.qty_tick_size ?? r.contract_size),
          tickBands,
          minQuantity: amount(r.min_trade_amount),
        };
      }
      const r = await new Coinbase({}, marketTransport).getPublicProduct({ product_id: symbol });
      return {
        tickSize: amount(r.price_increment || r.quote_increment),
        stepSize: amount(r.base_increment),
        ...minima(r.base_min_size, r.quote_min_size),
      };
    }
    case 'kraken': {
      if (spot) {
        const { result } = await new KrakenSpot({}, marketTransport).getAssetPairs({ pair: symbol });
        const r = required(Object.values(result)[0]);
        return {
          tickSize: r.tick_size ? amount(r.tick_size) : increment(r.pair_decimals),
          stepSize: increment(r.lot_decimals),
          ...minima(r.ordermin, r.costmin),
        };
      }
      const { instruments } = await new KrakenFutures({}, marketTransport).getInstruments();
      const r = required(instruments.find((x) => x.symbol.toUpperCase() === symbol));
      const contractSize = amount(r.contractSize);
      return {
        tickSize: amount(r.tickSize),
        stepSize: new D(contractSize).mul(increment(r.contractValueTradePrecision)).toFixed(),
        contractSize,
      };
    }
    case 'htx': {
      if (spot) {
        const { data } = await new HtxSpot({}, marketTransport).getMarketSymbolsSettings({ symbols: symbol });
        const r = required(data.find((x) => x.symbol === symbol));
        return { tickSize: increment(r.pp), stepSize: increment(r.ap), ...minima(undefined, r.minov) };
      }
      const { data } = await new HtxFutures({}, marketTransport).getLinearSwapContractInfo({
        contract_code: symbol,
      });
      const r = required(data.find((x) => x.contract_code === symbol));
      return {
        tickSize: amount(r.price_tick),
        stepSize: amount(r.contract_size),
        contractSize: amount(r.contract_size),
      };
    }
    case 'hyperliquid': {
      const client = new Hyperliquid({}, marketTransport);
      let decimals: number;
      if (spot) {
        const { tokens, universe } = await client.getSpotMetadata();
        const matches = universe.filter((p) =>
          p.tokens.every(
            (id, idx) => tokens.find((t) => t.index === id)?.name.toUpperCase() === symbol.split('/')[idx],
          ),
        );
        if (matches.length !== 1) throw new OrderKitError('Unknown or ambiguous spot pair');
        decimals = required(tokens.find((t) => t.index === matches[0]!.tokens[0])).szDecimals;
      } else {
        const { universe } = await client.getPerpMetadata();
        decimals = required(universe.find((x) => x.name.toUpperCase() === symbol)).szDecimals;
      }
      return {
        tickSize: increment((spot ? 8 : 6) - decimals),
        stepSize: increment(decimals),
        minNotional: '10',
      };
    }
  }
}
export async function fetchInstrumentRules(
  exchange: ExchangeId,
  symbol: SymbolInput,
): Promise<InstrumentRules> {
  const i = instrument(exchange, symbol);
  const rules = await lookup(i);
  return {
    ...i,
    ...rules,
    priceDecimals: new D(rules.tickSize).dp(),
    quantityDecimals: new D(rules.stepSize).dp(),
  };
}
