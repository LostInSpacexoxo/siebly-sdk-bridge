import type { RestClient } from '@siebly/hyperliquid-api';
import { dec } from '../model.js';
import { Book, id, instrument, numberArg, quantum, sub, type Driver } from './common.js';
export function hyperliquid(client: RestClient): Driver {
  return {
    async markets() {
      const [[s, sc], [p, pc]] = await Promise.all([
        client.getSpotAssetContexts(),
        client.getPerpAssetContexts(),
      ]);
      const tokens = new Map(s.tokens.map((t) => [t.index, t]));
      const prices = new Map(sc.map((t) => [t.coin, t.midPx ?? t.markPx]));
      return [
        ...s.universe.flatMap((i) => {
          const base = tokens.get(i.tokens[0])!,
            quote = tokens.get(i.tokens[1])!;
          return instrument({
            exchange: 'hyperliquid',
            market: 'spot',
            symbol: i.name,
            base: base.name,
            quote: quote.name,
            price: prices.get(i.name),
            tick: quantum(8 - base.szDecimals),
            step: quantum(base.szDecimals),
            multiplier: 1,
            minSize: 0,
            minNotional: 10,
          }).map((m) => ({ ...m, assetId: 10000 + i.index, significantFigures: 5 }));
        }),
        ...p.universe.flatMap((i, index) =>
          i.isDelisted
            ? []
            : instrument({
                exchange: 'hyperliquid',
                market: 'perp',
                symbol: i.name,
                base: i.name,
                quote: 'USDC',
                price: pc[index]?.markPx,
                tick: quantum(6 - i.szDecimals),
                step: quantum(i.szDecimals),
                multiplier: 1,
                minSize: 0,
                minNotional: 10,
              }).map((m) => ({ ...m, assetId: index, significantFigures: 5 })),
        ),
      ];
    },
    async account(markets) {
      const account = new Book('hyperliquid', markets);
      const [{ spot, perp }, orders, mode] = await Promise.all([
        client.getBalances(),
        client.getFrontendOpenOrders(),
        client.getUserAbstraction(),
      ]);
      spot.balances.forEach((x) => account.balance(x.coin, sub(x.total, x.hold), x.hold));
      let pnl = dec(0);
      perp.assetPositions.forEach(({ position: x }) => {
        account.position({
          symbol: x.coin,
          signedSize: x.szi,
          entry: x.entryPx,
          pnl: x.unrealizedPnl,
          leverage: x.leverage.value,
          liquidation: x.liquidationPx,
        });
        pnl = pnl.plus(x.unrealizedPnl);
      });
      if (mode !== 'unifiedAccount' && mode !== 'portfolioMargin')
        account.balance(
          'USDC',
          perp.withdrawable,
          dec(perp.marginSummary.accountValue).minus(pnl).minus(perp.withdrawable).toFixed(),
        );
      orders.forEach((x) => {
        const market = markets.find((i) => i.symbol === x.coin)?.market;
        if (!market) throw new Error('Unrecognized Hyperliquid order instrument');
        account.order({
          market,
          symbol: x.coin,
          orderId: id(x.oid),
          clientId: x.cloid,
          direction: x.side,
          type: x.orderType,
          price: x.limitPx,
          quantity: x.origSz,
          filled: sub(x.origSz, x.sz),
          reduceOnly: x.reduceOnly,
          time: x.timestamp,
        });
      });
      return account;
    },
    async cancel(o) {
      const r = await client.cancelOrders({
        cancels: [{ a: o.assetId ?? o.symbol, o: numberArg(o.orderId) }],
      });
      if (r.status !== 'ok' || r.response.data.statuses[0] !== 'success')
        throw new Error('Hyperliquid cancel rejected');
      return o.orderId;
    },
  };
}
