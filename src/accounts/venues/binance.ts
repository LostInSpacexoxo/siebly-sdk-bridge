import type { MainClient, USDMClient } from 'binance';
import { Book, id, instrument, mid, numberArg, sub, type Driver } from './common.js';

export function binance(spot: MainClient, perp: USDMClient): Driver {
  return {
    async markets() {
      const [spotInfo, perpInfo, books, marks] = await Promise.all([
        spot.getExchangeInfo(),
        perp.getExchangeInfo(),
        spot.getSymbolOrderBookTicker(),
        perp.getMarkPrice(),
      ]);
      const prices = new Map(
        (Array.isArray(books) ? books : [books]).map((b) => [b.symbol, mid(b.bidPrice, b.askPrice)]),
      );
      const mark = new Map(marks.map((m) => [m.symbol, m.markPrice]));
      return [...spotInfo.symbols, ...perpInfo.symbols].flatMap((i) => {
        const futures = 'contractType' in i;
        if (
          i.status !== 'TRADING' ||
          (futures && (i.contractType !== 'PERPETUAL' || i.marginAsset !== 'USDT'))
        )
          return [];
        const price = i.filters.find((f) => f.filterType === 'PRICE_FILTER');
        const lot = i.filters.find((f) => f.filterType === 'LOT_SIZE');
        const min = i.filters.find((f) => f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL');
        if (!price || !lot) return [];
        return instrument({
          exchange: 'binance',
          market: futures ? 'perp' : 'spot',
          symbol: i.symbol,
          base: i.baseAsset,
          quote: i.quoteAsset,
          price: futures ? mark.get(i.symbol) : prices.get(i.symbol),
          tick: price.tickSize,
          step: lot.stepSize,
          multiplier: 1,
          minSize: lot.minQty,
          minNotional: min && 'notional' in min ? min.notional : min?.minNotional,
        });
      });
    },
    async account(markets) {
      const book = new Book('binance', markets);
      const [spotWallet, futuresWallet, positions, spotOrders, futuresOrders, configs] = await Promise.all([
        spot.getAccountInformation(),
        perp.getBalanceV3(),
        perp.getPositionsV3(),
        spot.getOpenOrders(),
        perp.getAllOpenOrders(),
        perp.getFuturesSymbolConfig({}),
      ]);
      spotWallet.balances.forEach((x) => book.balance(x.asset, x.free, x.locked));
      futuresWallet.forEach((x) =>
        book.balance(x.asset, x.availableBalance, sub(x.balance, x.availableBalance)),
      );
      const leverage = new Map(configs.map((x) => [x.symbol, x.leverage]));
      positions
        .filter((x) => x.marginAsset === 'USDT' && x.symbol.endsWith('USDT'))
        .forEach((x) =>
          book.position({
            symbol: x.symbol,
            signedSize: x.positionAmt,
            entry: x.entryPrice,
            pnl: x.unRealizedProfit,
            leverage: leverage.get(x.symbol),
            liquidation: x.liquidationPrice,
            mode: x.positionSide,
          }),
        );
      spotOrders.forEach((x) =>
        book.order({
          market: 'spot',
          symbol: x.symbol,
          orderId: x.orderId,
          clientId: x.clientOrderId,
          direction: x.side,
          type: x.type,
          price: x.price,
          quantity: x.origQty,
          filled: x.executedQty,
          reduceOnly: false,
          time: x.time,
        }),
      );
      futuresOrders
        .filter((x) => x.symbol.endsWith('USDT'))
        .forEach((x) =>
          book.order({
            market: 'perp',
            symbol: x.symbol,
            orderId: x.orderId,
            clientId: x.clientOrderId,
            direction: x.side,
            type: x.type,
            price: x.price,
            quantity: x.origQty,
            filled: x.executedQty,
            reduceOnly: x.reduceOnly,
            time: x.time,
          }),
        );
      return book;
    },
    async cancel(o) {
      return id(
        (
          await (o.market === 'spot' ? spot : perp).cancelOrder({
            symbol: o.symbol,
            orderId: numberArg(o.orderId),
          })
        ).orderId,
      );
    },
  };
}
