import { BinanceSpot, BinanceFutures, Coinbase } from './clients.js';
import { getOrderIdPrefix as htxPrefix, generateNewOrderID as htxId } from '@siebly/htx-api';
import { OrderKitError } from './errors.js';
import { randomBytes, randomUUID, randomInt } from 'node:crypto';
import type { SubmitFuturesOrderReq, SubmitSpotOrderReq } from 'gateio-api';
import type { NewSpotOrderParams, NewFuturesOrderParams } from 'binance';
import type { OrderParamsV5 } from 'bybit-api';
import type { OrderRequest } from 'okx-api';
import type { SpotOrderRequestV2, FuturesPlaceOrderRequestV2 } from 'bitget-api';
import type { Order, SubmitHFOrderRequest } from 'kucoin-api';
import type { AdvTradeGlobalPlaceOrderRequest, SubmitAdvTradeOrderRequest } from 'coinbase-api';
import type { FuturesSendOrderParams, SpotSubmitOrderParams } from '@siebly/kraken-api';
import type { FuturesSubmitOrderReq, SpotV1OrderPlaceReq } from '@siebly/htx-api';
import type { SubmitLimitOrderRequest } from '@siebly/hyperliquid-api';
import { D, exactNumber, positive } from './rounding.js';
import { coinbasePerpetual, checkExchange, parseCanonicalSymbol, toExchangeSymbol } from './symbols.js';
import { gateSettlement } from './market-data.js';
import type { ExchangeId, MarketType, Numeric, UnifiedOrderRequest } from './types.js';

export const hyperliquidNotice =
  'Hyperliquid SDK referral code SIEBLY: live writes may set this referral and trigger main-wallet approval of a 0.1% builder fee.';
export function validateUnifiedOrder(order: UnifiedOrderRequest): void {
  checkExchange(order.exchange);
  if (
    !['spot', 'perp'].includes(order.market) ||
    parseCanonicalSymbol(order.symbol, order.market).market !== order.market
  )
    throw new OrderKitError('Order market mismatch');
  if (!['buy', 'sell'].includes(order.side) || order.type !== 'limit')
    throw new OrderKitError('Invalid side or order type');
  positive(order.quantity, 'quantity');
  positive(order.price, 'limit price');
  if (order.timeInForce !== undefined && !['GTC', 'IOC', 'FOK', 'POST_ONLY'].includes(order.timeInForce))
    throw new OrderKitError('Invalid time in force');
  if (order.reduceOnly !== undefined && typeof order.reduceOnly !== 'boolean')
    throw new OrderKitError('Invalid reduceOnly');
  if (order.reduceOnly && order.market !== 'perp')
    throw new OrderKitError('reduceOnly requires a perpetual contract');
  if (
    order.clientOrderId !== undefined &&
    (typeof order.clientOrderId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(order.clientOrderId))
  )
    throw new OrderKitError('Invalid client order ID');
}
export interface MappingContext {
  contractSize?: Numeric;
  accountId?: string;
}
function mapped<
  const E extends ExchangeId,
  const M extends MarketType,
  const P extends string,
  const C extends string,
  const K extends string,
  T extends object,
>(exchange: E, market: M, sdkPackage: P, clientClass: C, method: K, payload: T, warnings: string[] = []) {
  // Some SDK form encoders serialize an absent option as the literal string "undefined".
  for (const key in payload) {
    if (payload[key] === undefined) delete payload[key];
  }
  return { exchange, market, sdkPackage, clientClass, method, payload, warnings };
}

export function mapOrderToSdkPayload(order: UnifiedOrderRequest, context: MappingContext = {}) {
  validateUnifiedOrder(order);
  const { exchange, market, side, type, reduceOnly, clientOrderId } = order;
  const canonical = parseCanonicalSymbol(order.symbol, market);
  const symbol = toExchangeSymbol(exchange, canonical);
  const size = positive(order.quantity, 'quantity').toFixed();
  const price = positive(order.price, 'price').toFixed();
  const tif = order.timeInForce ?? 'GTC';
  const postOnly = tif === 'POST_ONLY';
  const contractCount = () => new D(size).div(positive(context.contractSize, 'base units per contract'));
  const contracts = () => exactNumber(contractCount());
  switch (exchange) {
    case 'binance': {
      const sdk = market === 'spot' ? new BinanceSpot() : new BinanceFutures();
      const prefix = sdk.getOrderIdPrefix();
      const orderId = clientOrderId
        ? clientOrderId.startsWith(prefix)
          ? clientOrderId
          : prefix + clientOrderId
        : sdk.generateNewOrderId();
      if (orderId.length > 36) throw new OrderKitError('Binance client order ID exceeds 36 characters');
      const common = {
        symbol,
        side: side === 'buy' ? 'BUY' : 'SELL',
        newClientOrderId: orderId,
      } as const;
      if (market === 'spot')
        return mapped(exchange, market, 'binance', 'MainClient', 'submitNewOrder', {
          ...common,
          type: postOnly ? 'LIMIT_MAKER' : 'LIMIT',
          quantity: size,
          price,
          timeInForce: !postOnly ? tif : undefined,
        } satisfies NewSpotOrderParams);
      return mapped(exchange, market, 'binance', 'USDMClient', 'submitNewOrder', {
        ...common,
        type: 'LIMIT',
        quantity: exactNumber(new D(size)),
        price: exactNumber(new D(price)),
        timeInForce: postOnly ? 'GTX' : tif,
        reduceOnly: reduceOnly === undefined ? undefined : reduceOnly ? 'true' : 'false',
      } satisfies NewFuturesOrderParams);
    }
    case 'bybit': {
      if (clientOrderId && clientOrderId.length > 36)
        throw new OrderKitError('Bybit client order ID exceeds 36 characters');
      const common = {
        symbol,
        side: side === 'buy' ? 'Buy' : 'Sell',
        orderType: 'Limit',
        qty: size,
        price,
        timeInForce: postOnly ? 'PostOnly' : tif,
        orderLinkId: clientOrderId,
      } as const;
      if (market === 'spot')
        return mapped(exchange, market, 'bybit-api', 'RestClientV5', 'submitOrder', {
          ...common,
          category: 'spot',
        } satisfies OrderParamsV5);
      return mapped(exchange, market, 'bybit-api', 'RestClientV5', 'submitOrder', {
        ...common,
        category: 'linear',
        reduceOnly,
      } satisfies OrderParamsV5);
    }
    case 'okx': {
      if (clientOrderId && !/^[a-zA-Z0-9]{1,32}$/.test(clientOrderId))
        throw new OrderKitError('OKX client order ID must be alphanumeric and at most 32 characters');
      const ordType = ({ GTC: 'limit', IOC: 'ioc', FOK: 'fok', POST_ONLY: 'post_only' } as const)[tif];
      const common = { instId: symbol, side, ordType, px: price, clOrdId: clientOrderId } as const;
      if (market === 'spot')
        return mapped(exchange, market, 'okx-api', 'RestClient', 'submitOrder', {
          ...common,
          tdMode: 'cash',
          sz: size,
        } satisfies OrderRequest);
      return mapped(exchange, market, 'okx-api', 'RestClient', 'submitOrder', {
        ...common,
        tdMode: 'cross',
        sz: contractCount().toFixed(),
        reduceOnly,
      } satisfies OrderRequest);
    }
    case 'bitget': {
      const force = ({ GTC: 'gtc', IOC: 'ioc', FOK: 'fok', POST_ONLY: 'post_only' } as const)[tif];
      const common = { symbol, side, orderType: type, price, clientOid: clientOrderId };
      if (market === 'spot')
        return mapped(exchange, market, 'bitget-api', 'RestClientV2', 'spotSubmitOrder', {
          ...common,
          size,
          force,
        } satisfies SpotOrderRequestV2);
      return mapped(exchange, market, 'bitget-api', 'RestClientV2', 'futuresSubmitOrder', {
        ...common,
        productType: 'USDT-FUTURES',
        marginCoin: 'USDT',
        marginMode: 'crossed',
        size,
        force,
        reduceOnly: reduceOnly === undefined ? undefined : reduceOnly ? 'YES' : 'NO',
      } satisfies FuturesPlaceOrderRequestV2);
    }
    case 'gateio': {
      const text = clientOrderId === undefined ? undefined : 't-' + clientOrderId;
      if (text && text.length > 30) throw new OrderKitError('Gate client order ID exceeds 28 characters');
      const gateTif = ({ GTC: 'gtc', IOC: 'ioc', FOK: 'fok', POST_ONLY: 'poc' } as const)[tif];
      if (market === 'spot')
        return mapped(exchange, market, 'gateio-api', 'RestClient', 'submitSpotOrder', {
          currency_pair: symbol,
          account: 'spot',
          side,
          type,
          amount: size,
          price,
          time_in_force: gateTif,
          text,
        } satisfies SubmitSpotOrderReq);
      return mapped(exchange, market, 'gateio-api', 'RestClient', 'submitFuturesOrder', {
        settle: gateSettlement(canonical.quote),
        contract: symbol,
        size: exactNumber(contractCount().times(side === 'sell' ? -1 : 1)),
        price,
        tif: gateTif,
        reduce_only: reduceOnly,
        text,
      } satisfies SubmitFuturesOrderReq);
    }
    case 'kucoin': {
      const clientOid = clientOrderId ?? randomUUID();
      if (market === 'spot')
        return mapped(exchange, market, 'kucoin-api', 'SpotClient', 'submitHFOrder', {
          symbol,
          clientOid,
          type,
          side,
          size,
          price,
          timeInForce: tif !== 'POST_ONLY' ? tif : undefined,
          postOnly: postOnly || undefined,
        } satisfies SubmitHFOrderRequest);
      if (tif === 'FOK') throw new OrderKitError('KuCoin futures does not support FOK');
      return mapped(exchange, market, 'kucoin-api', 'FuturesClient', 'submitOrder', {
        symbol,
        clientOid,
        type,
        side,
        size: contracts(),
        price,
        reduceOnly,
        timeInForce: tif !== 'POST_ONLY' ? tif : undefined,
        postOnly: postOnly || undefined,
      } satisfies Order);
    }
    case 'coinbase': {
      if (market === 'perp')
        return mapped(
          exchange,
          market,
          'coinbase-api',
          'CBAdvancedTradeGlobalClient',
          side === 'buy' ? 'submitBuy' : 'submitSell',
          {
            instrument_name: coinbasePerpetual(canonical.base),
            amount: exactNumber(new D(size)),
            type,
            price: exactNumber(new D(price)),
            reduce_only: reduceOnly,
            post_only: postOnly || undefined,
            reject_post_only: postOnly || undefined,
            label: clientOrderId,
            time_in_force:
              tif === 'IOC' ? 'immediate_or_cancel' : tif === 'FOK' ? 'fill_or_kill' : 'good_til_cancelled',
          } satisfies AdvTradeGlobalPlaceOrderRequest,
        );
      const limit = { base_size: size, limit_price: price };
      const config: SubmitAdvTradeOrderRequest['order_configuration'] =
        tif === 'IOC'
          ? { sor_limit_ioc: limit }
          : tif === 'FOK'
            ? { limit_limit_fok: limit }
            : { limit_limit_gtc: { ...limit, post_only: postOnly } };
      return mapped(exchange, market, 'coinbase-api', 'CBAdvancedTradeClient', 'submitOrder', {
        client_order_id: clientOrderId ?? new Coinbase().generateNewOrderId(),
        product_id: symbol,
        side: side === 'buy' ? 'BUY' : 'SELL',
        order_configuration: config,
      } satisfies SubmitAdvTradeOrderRequest);
    }
    case 'kraken': {
      if (market === 'spot')
        return mapped(exchange, market, '@siebly/kraken-api', 'SpotClient', 'submitOrder', {
          pair: symbol,
          type: side,
          ordertype: type,
          volume: size,
          price,
          cl_ord_id: clientOrderId,
          oflags: postOnly ? 'post' : undefined,
          timeinforce: tif !== 'POST_ONLY' ? tif : undefined,
        } satisfies SpotSubmitOrderParams);
      return mapped(exchange, market, '@siebly/kraken-api', 'DerivativesClient', 'submitOrder', {
        symbol,
        side,
        size: contracts(),
        limitPrice: exactNumber(new D(price)),
        orderType: ({ POST_ONLY: 'post', FOK: 'fok', IOC: 'ioc', GTC: 'lmt' } as const)[tif],
        cliOrdId: clientOrderId,
        reduceOnly,
      } satisfies FuturesSendOrderParams);
    }
    case 'htx': {
      if (market === 'spot') {
        const suffix = ({ POST_ONLY: 'limit-maker', FOK: 'limit-fok', IOC: 'ioc', GTC: 'limit' } as const)[
          tif
        ];
        return mapped(
          exchange,
          market,
          '@siebly/htx-api',
          'SpotClient',
          'submitOrder',
          {
            'account-id': context.accountId ?? '<HTX_ACCOUNT_ID>',
            symbol,
            type: `${side}-${suffix}`,
            amount: size,
            price,
            'client-order-id': clientOrderId
              ? clientOrderId.startsWith(htxPrefix())
                ? clientOrderId
                : htxPrefix() + clientOrderId
              : htxId(),
          } satisfies SpotV1OrderPlaceReq,
          context.accountId ? [] : ['Preview account placeholder. Live execution requires HTX_ACCOUNT_ID.'],
        );
      }
      const volume = contracts();
      if (!Number.isSafeInteger(volume)) throw new OrderKitError('HTX requires whole contracts');
      if (
        clientOrderId &&
        (!/^[1-9]\d*$/.test(clientOrderId) || !Number.isSafeInteger(Number(clientOrderId)))
      )
        throw new OrderKitError('HTX futures requires a positive safe integer client order ID');
      return mapped(exchange, market, '@siebly/htx-api', 'FuturesClient', 'submitLinearSwapIsolatedOrder', {
        contract_code: symbol,
        volume,
        direction: side,
        price,
        lever_rate: 1,
        offset: 'both',
        reduce_only: reduceOnly ? 1 : undefined,
        order_price_type: ({ POST_ONLY: 'post_only', FOK: 'fok', IOC: 'ioc', GTC: 'limit' } as const)[tif],
        client_order_id: clientOrderId ? Number(clientOrderId) : randomInt(1, 2 ** 47),
      } satisfies FuturesSubmitOrderReq);
    }
    case 'hyperliquid': {
      if (tif === 'FOK') throw new OrderKitError('Hyperliquid does not support FOK');
      const id = clientOrderId ?? '0x' + randomBytes(16).toString('hex');
      if (!/^0x[0-9a-f]{32}$/i.test(id))
        throw new OrderKitError('Hyperliquid requires a 128-bit hex client order ID');
      const common = { symbol, side, size, reduceOnly, clientOrderId: id };
      return mapped(
        exchange,
        market,
        '@siebly/hyperliquid-api',
        'RestClient',
        'submitLimitOrder',
        {
          ...common,
          price,
          timeInForce: tif === 'IOC' ? 'IOC' : 'GTC',
          postOnly,
        } satisfies SubmitLimitOrderRequest,
        [hyperliquidNotice],
      );
    }
  }
}

export type MappedSdkOrder = ReturnType<typeof mapOrderToSdkPayload>;
