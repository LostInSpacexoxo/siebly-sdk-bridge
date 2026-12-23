import type { RestClientV5 } from 'bybit-api';
import { Book, id, instrument, mid, pages, signed, sub, type Driver } from './common.js';
function result<T>(r: { retCode: number; result: T }) {
  if (r.retCode !== 0) throw new Error('Bybit request rejected');
  return r.result;
}
export function bybit(client: RestClientV5): Driver {
  return {
    async markets() {
      const [spot, linear, st, pt] = await Promise.all([
        client.getInstrumentsInfo({ category: 'spot' }),
        pages(async (cursor) => {
          const r = result(await client.getInstrumentsInfo({ category: 'linear', cursor }));
          return { rows: r.list, next: r.nextPageCursor };
        }),
        client.getTickers({ category: 'spot' }),
        client.getTickers({ category: 'linear' }),
      ]);
      const mids = new Map(result(st).list.map((x) => [x.symbol, mid(x.bid1Price, x.ask1Price)]));
      const marks = new Map(result(pt).list.map((x) => [x.symbol, x.markPrice]));
      return [
        ...result(spot)
          .list.filter((i) => i.status === 'Trading')
          .flatMap((i) =>
            instrument({
              exchange: 'bybit',
              market: 'spot',
              symbol: i.symbol,
              base: i.baseCoin,
              quote: i.quoteCoin,
              price: mids.get(i.symbol),
              tick: i.priceFilter.tickSize,
              step: i.lotSizeFilter.basePrecision,
              multiplier: 1,
              minSize: i.lotSizeFilter.minOrderQty,
              minNotional: i.lotSizeFilter.minOrderAmt,
            }),
          ),
        ...linear
          .filter(
            (i) => i.status === 'Trading' && i.contractType === 'LinearPerpetual' && i.settleCoin === 'USDT',
          )
          .flatMap((i) =>
            instrument({
              exchange: 'bybit',
              market: 'perp',
              symbol: i.symbol,
              base: i.baseCoin,
              quote: i.quoteCoin,
              price: marks.get(i.symbol),
              tick: i.priceFilter.tickSize,
              step: i.lotSizeFilter.qtyStep,
              multiplier: 1,
              minSize: i.lotSizeFilter.minOrderQty,
              minNotional: i.lotSizeFilter.minNotionalValue,
            }),
          ),
      ];
    },
    async account(markets) {
      const account = new Book('bybit', markets);
      const wallet = result(await client.getWalletBalance({ accountType: 'UNIFIED' }));
      wallet.list
        .flatMap((x) => x.coin)
        .forEach((x) => account.balance(x.coin, sub(x.walletBalance, x.locked || 0), x.locked || 0));
      const positions = await pages(async (cursor) => {
        const r = result(await client.getPositionInfo({ category: 'linear', settleCoin: 'USDT', cursor }));
        return { rows: r.list, next: r.nextPageCursor };
      });
      positions
        .filter((x) => x.side === 'Buy' || x.side === 'Sell')
        .forEach((x) =>
          account.position({
            symbol: x.symbol,
            signedSize: signed(x.size, x.side),
            entry: x.avgPrice,
            pnl: x.unrealisedPnl,
            leverage: x.leverage,
            liquidation: x.liqPrice,
            mode: String(x.positionIdx),
          }),
        );
      for (const category of ['spot', 'linear'] as const) {
        const orders = await pages(async (cursor) => {
          const r = result(
            await client.getActiveOrders({
              category,
              settleCoin: category === 'linear' ? 'USDT' : undefined,
              cursor,
            }),
          );
          return { rows: r.list, next: r.nextPageCursor };
        });
        orders.forEach((x) => {
          const quote = category === 'spot' && x.marketUnit === 'quoteCoin';
          account.order({
            market: category === 'spot' ? 'spot' : 'perp',
            symbol: x.symbol,
            orderId: x.orderId,
            clientId: x.orderLinkId,
            direction: x.side,
            type: x.orderType,
            price: x.price,
            quantity: x.qty,
            filled: quote ? x.cumExecValue || 0 : x.cumExecQty || 0,
            reduceOnly: x.reduceOnly,
            time: x.createdTime,
            quantityUnit: quote ? 'quote' : category === 'spot' ? 'base' : 'contracts',
          });
        });
      }
      return account;
    },
    async cancel(o) {
      return id(
        result(
          await client.cancelOrder({
            category: o.market === 'spot' ? 'spot' : 'linear',
            symbol: o.symbol,
            orderId: o.orderId,
          }),
        ).orderId,
      );
    },
  };
}
