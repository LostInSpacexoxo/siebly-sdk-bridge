import type { RestClientV2 } from 'bitget-api';
import { dec } from '../model.js';
import { Book, id, instrument, mid, pages, quantum, signed, sub, type Driver } from './common.js';
const productType = 'USDT-FUTURES' as const;
function data<T>(r: { code: string; data: T }) {
  if (r.code !== '00000') throw new Error('Bitget request rejected');
  return r.data;
}
export function bitget(client: RestClientV2): Driver {
  return {
    async markets() {
      const [s, p, t, m] = await Promise.all([
        client.getSpotSymbolInfo(),
        client.getFuturesContractConfig({ productType }),
        client.getSpotTicker(),
        client.getFuturesAllTickers({ productType }),
      ]);
      const mids = new Map(data(t).map((x) => [x.symbol, mid(x.bidPr, x.askPr)]));
      const marks = new Map(data(m).map((x) => [x.symbol, x.markPrice]));
      return [
        ...data(s)
          .filter((i) => i.status === 'online')
          .flatMap((i) =>
            instrument({
              exchange: 'bitget',
              market: 'spot',
              symbol: i.symbol,
              base: i.baseCoin,
              quote: i.quoteCoin,
              price: mids.get(i.symbol),
              tick: quantum(i.pricePrecision),
              step: quantum(i.quantityPrecision),
              multiplier: 1,
              minSize: i.minTradeAmount,
              minNotional: i.minTradeUSDT,
            }),
          ),
        ...data(p)
          .filter((i) => i.symbolType === 'perpetual' && i.symbolStatus === 'normal')
          .flatMap((i) =>
            instrument({
              exchange: 'bitget',
              market: 'perp',
              symbol: i.symbol,
              base: i.baseCoin,
              quote: i.quoteCoin,
              price: marks.get(i.symbol),
              tick: dec(i.priceEndStep).times(quantum(i.pricePlace)).toFixed(),
              step: i.sizeMultiplier,
              multiplier: 1,
              minSize: i.minTradeNum,
              minNotional: i.minTradeUSDT,
            }),
          ),
      ];
    },
    async account(markets) {
      const account = new Book('bitget', markets);
      const [assets, wallet, positions] = await Promise.all([
        client.getSpotAccountAssets(),
        client.getFuturesAccountAssets({ productType }),
        client.getFuturesPositions({ productType, marginCoin: 'USDT' }),
      ]);
      data(assets).forEach((x) =>
        account.balance(x.coin, x.available, dec(x.frozen).plus(x.locked).toFixed()),
      );
      data(wallet).forEach((x) =>
        account.balance(x.marginCoin, x.available, sub(sub(x.accountEquity, x.unrealizedPL), x.available)),
      );
      data(positions).forEach((x) =>
        account.position({
          symbol: x.symbol,
          signedSize: signed(x.total, x.holdSide),
          entry: x.openPriceAvg,
          pnl: x.unrealizedPL,
          leverage: x.leverage,
          liquidation: x.liquidationPrice,
          mode: x.marginMode + '/' + x.posMode,
        }),
      );
      const spot = await pages(async (idLessThan) => {
        const rows = data(await client.getSpotOpenOrders({ idLessThan, limit: '100' }));
        return { rows, next: rows.length === 100 ? rows.at(-1)?.orderId : undefined };
      });
      spot.forEach((x) =>
        account.order({
          market: 'spot',
          symbol: x.symbol,
          orderId: x.orderId,
          clientId: x.clientOid,
          direction: x.side,
          type: x.orderType,
          price: x.priceAvg,
          quantity: x.size,
          filled: x.orderType === 'market' && x.side === 'buy' ? x.quoteVolume : x.baseVolume || 0,
          reduceOnly: false,
          time: x.cTime,
          quantityUnit: x.orderType === 'market' && x.side === 'buy' ? 'quote' : 'base',
        }),
      );
      for (const status of ['live', 'partially_filled'] as const) {
        const futures = await pages(async (idLessThan) => {
          const r = data(
            await client.getFuturesOpenOrders({ productType, status, idLessThan, limit: '100' }),
          );
          const rows = r.entrustedList ?? [];
          return { rows, next: rows.length === 100 ? r.endId : undefined };
        });
        futures.forEach((x) =>
          account.order({
            market: 'perp',
            symbol: x.symbol,
            orderId: x.orderId,
            clientId: x.clientOid,
            direction: x.side,
            type: x.orderType,
            price: x.price,
            quantity: x.size,
            filled: x.baseVolume || 0,
            reduceOnly:
              (x as typeof x & { reduceOnly?: string }).reduceOnly === 'YES' || x.tradeSide === 'close',
            time: x.cTime,
          }),
        );
      }
      return account;
    },
    async cancel(o) {
      const r =
        o.market === 'spot'
          ? await client.spotCancelOrder({ symbol: o.symbol, orderId: o.orderId })
          : await client.futuresCancelOrder({ productType, symbol: o.symbol, orderId: o.orderId });
      return id(data(r).orderId);
    },
  };
}
