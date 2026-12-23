import type { SpotClient, FuturesClient } from 'kucoin-api';
import { dec } from '../model.js';
import { Book, id, instrument, mid, numbered, sub, type Driver } from './common.js';
export function kucoin(spotClient: SpotClient, perpClient: FuturesClient): Driver {
  return {
    async markets() {
      const [spot, tickers, contracts] = await Promise.all([
        spotClient.getSymbols(),
        spotClient.getTickers(),
        perpClient.getSymbols(),
      ]);
      // The bulk endpoint returns symbol/buy/sell. The SDK declares the single-symbol ticker shape.
      const prices = new Map(
        (tickers.data.ticker as unknown as { symbol: string; buy: string; sell: string }[]).map((t) => [
          t.symbol,
          mid(t.buy, t.sell),
        ]),
      );
      return [
        ...spot.data
          .filter((i) => i.enableTrading)
          .flatMap((i) =>
            instrument({
              exchange: 'kucoin',
              market: 'spot',
              symbol: i.symbol,
              base: i.baseCurrency,
              quote: i.quoteCurrency,
              price: prices.get(i.symbol),
              tick: i.priceIncrement,
              step: i.baseIncrement,
              multiplier: 1,
              minSize: i.baseMinSize,
              minNotional: i.minFunds,
            }),
          ),
        ...contracts.data
          .filter((i) => !i.isInverse && i.settleCurrency === 'USDT' && !i.expireDate)
          .flatMap((i) =>
            instrument({
              exchange: 'kucoin',
              market: 'perp',
              symbol: i.symbol,
              base: i.baseCurrency === 'XBT' ? 'BTC' : i.baseCurrency,
              quote: i.quoteCurrency,
              price: i.markPrice,
              tick: i.tickSize,
              step: i.lotSize,
              multiplier: i.multiplier,
            }),
          ),
      ];
    },
    async account(markets) {
      const account = new Book('kucoin', markets);
      const [balances, futures, positions, symbols, orders] = await Promise.all([
        spotClient.getBalances(),
        perpClient.getBalance({ currency: 'USDT' }),
        perpClient.getPositions({ currency: 'USDT' }),
        spotClient.getHFActiveSymbols(),
        numbered(
          async (page) =>
            (
              await perpClient.getOrders({ status: 'active', currentPage: page, pageSize: 50 } as Parameters<
                FuturesClient['getOrders']
              >[0])
            ).data.items,
          50,
        ),
      ]);
      balances.data
        .filter((x) => x.type === 'trade' || x.type === 'main')
        .forEach((x) => account.balance(x.currency, x.available, x.holds));
      const f = futures.data;
      account.balance(
        f.currency,
        f.availableBalance,
        sub(sub(f.accountEquity, f.unrealisedPNL), f.availableBalance),
      );
      positions.data.forEach((x) =>
        account.position({
          symbol: x.symbol,
          signedSize: x.currentQty,
          entry: x.avgEntryPrice,
          pnl: x.unrealisedPnl,
          leverage: x.leverage,
          liquidation: x.liquidationPrice,
          mode: x.marginMode,
        }),
      );
      for (const symbol of symbols.data.symbols) {
        const rows = await numbered(
          async (page) =>
            (await spotClient.getHFActiveOrdersPaginated({ symbol, pageNum: page, pageSize: 100 })).data
              .items,
          100,
        );
        rows.forEach((x) => {
          const quote = x.type === 'market' && dec(x.size || 0).isZero();
          account.order({
            market: 'spot',
            symbol,
            orderId: x.id,
            clientId: x.clientOid,
            direction: x.side,
            type: x.type,
            price: x.price,
            quantity: quote ? x.funds : x.size,
            filled: quote ? x.dealFunds : x.dealSize,
            reduceOnly: false,
            time: x.createdAt,
            quantityUnit: quote ? 'quote' : 'base',
          });
        });
      }
      orders
        .filter((x) => x.settleCurrency === 'USDT')
        .forEach((x) =>
          account.order({
            market: 'perp',
            symbol: x.symbol,
            orderId: x.id,
            clientId: x.clientOid,
            direction: x.side,
            type: x.type,
            price: x.price,
            quantity: x.size,
            filled: x.dealSize,
            reduceOnly: x.reduceOnly,
            time: x.createdAt,
          }),
        );
      return account;
    },
    async cancel(o) {
      if (o.market === 'spot')
        return id((await spotClient.cancelHFOrder({ orderId: o.orderId, symbol: o.symbol })).data.orderId);
      return id((await perpClient.cancelOrderById({ orderId: o.orderId })).data.cancelledOrderIds[0]);
    },
  };
}
