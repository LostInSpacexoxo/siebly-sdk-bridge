import type { SpotClient, DerivativesClient } from '@siebly/kraken-api';
import { dec } from '../model.js';
import { Book, instrument, mid, quantum, signed, sub, type Driver } from './common.js';
const aliases: Record<string, string> = {
  XBT: 'BTC',
  XXBT: 'BTC',
  XETH: 'ETH',
  ZUSD: 'USD',
  XXDG: 'DOGE',
  XDG: 'DOGE',
};
const asset = (spotClient: string) => aliases[spotClient.toUpperCase()] ?? spotClient.toUpperCase();
export function kraken(spotClient: SpotClient, perpClient: DerivativesClient): Driver {
  return {
    async markets() {
      const [spot, t, contracts, m] = await Promise.all([
        spotClient.getAssetPairs(),
        spotClient.getTicker(),
        perpClient.getInstruments(),
        perpClient.getTickers(),
      ]);
      const ticks = new Map(
        m.tickers.filter((x) => x.tag === 'perpetual' && !x.suspended).map((x) => [x.symbol, x]),
      );
      return [
        ...Object.entries(spot.result).flatMap(([key, i]) => {
          const price = t.result[key] ?? t.result[i.altname];
          const [base, quote] = i.wsname?.split('/') ?? [i.base, i.quote];
          return instrument({
            exchange: 'kraken',
            market: 'spot',
            symbol: i.altname,
            base: asset(base!),
            quote: asset(quote!),
            price: price && mid(price.b[0], price.a[0]),
            tick: i.tick_size ?? quantum(i.pair_decimals),
            step: quantum(i.lot_decimals),
            multiplier: 1,
            minSize: i.ordermin,
            minNotional: i.costmin,
          });
        }),
        ...contracts.instruments
          .filter((i) => /^PF_/i.test(i.symbol) && i.tradeable)
          .flatMap((i) => {
            const t = ticks.get(i.symbol);
            if (!t) return [];
            const [base, quote] = t.pair.split(':').join('/').split('/');
            return instrument({
              exchange: 'kraken',
              market: 'perp',
              symbol: i.symbol,
              base: asset(i.base ?? base!),
              quote: i.quote ?? quote!,
              price: t.markPrice,
              tick: i.tickSize!,
              step: quantum(i.contractValueTradePrecision!),
              multiplier: i.contractSize!,
            });
          }),
      ];
    },
    async account(markets) {
      const account = new Book('kraken', markets);
      const [a, f, positions, o, po] = await Promise.all([
        spotClient.getExtendedBalance(),
        perpClient.getAccounts(),
        perpClient.getOpenPositions(),
        spotClient.getOpenOrders(),
        perpClient.getOpenOrders(),
      ]);
      Object.entries(a.result).forEach(([key, x]) =>
        account.balance(asset(key), sub(x.balance, x.hold_trade), x.hold_trade),
      );
      Object.entries(f.accounts.flex?.currencies ?? {}).forEach(([key, x]) =>
        account.balance(asset(key.toUpperCase()), x.quantity, 0),
      );
      positions.openPositions
        .filter((x) => /^PF_/i.test(x.symbol))
        .forEach((x) =>
          account.position({
            symbol: x.symbol,
            signedSize: signed(x.size, x.side),
            entry: x.price,
            pnl: null,
            leverage: x.maxFixedLeverage,
          }),
        );
      Object.entries(o.result.open).forEach(([key, x]) =>
        account.order({
          market: 'spot',
          symbol: x.descr.pair,
          orderId: key,
          clientId: x.cl_ord_id,
          direction: x.descr.type,
          type: x.descr.ordertype,
          price: x.descr.price,
          quantity: x.vol,
          filled: x.vol_exec,
          reduceOnly: x.reduce_only ?? false,
          time: x.opentm * 1000,
        }),
      );
      po.openOrders
        .filter((x) => /^PF_/i.test(x.symbol))
        .forEach((x) =>
          account.order({
            market: 'perp',
            symbol: x.symbol,
            orderId: x.order_id,
            clientId: x.cliOrdId,
            direction: x.side,
            type: x.orderType,
            price: x.limitPrice ?? null,
            quantity: dec(x.filledSize).plus(x.unfilledSize!).toFixed(),
            filled: x.filledSize,
            reduceOnly: x.reduceOnly,
            time: x.receivedTime,
          }),
        );
      return account;
    },
    async cancel(o) {
      if (o.market === 'spot') {
        const r = await spotClient.cancelOrder({ txid: o.orderId });
        if (r.result.count !== 1) throw new Error('Kraken cancel rejected');
      } else if ((await perpClient.cancelOrder({ order_id: o.orderId })).cancelStatus.status !== 'cancelled')
        throw new Error('Kraken cancel rejected');
      return o.orderId;
    },
  };
}
