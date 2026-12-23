import type { RestClient } from 'gateio-api';
import { dec } from '../model.js';
import { Book, abs, id, instrument, mid, numbered, quantum, sub, type Driver } from './common.js';
const settle = 'usdt' as const;
export function gateio(client: RestClient): Driver {
  return {
    async markets() {
      const [pairs, tickers, contracts] = await Promise.all([
        client.getSpotCurrencyPairs(),
        client.getSpotTicker(),
        numbered((page) => client.getFuturesContracts({ settle, limit: 100, offset: (page - 1) * 100 }), 100),
      ]);
      const prices = new Map(tickers.map((t) => [t.currency_pair, mid(t.highest_bid, t.lowest_ask)]));
      return [
        ...pairs
          .filter((i) => i.trade_status === 'tradable')
          .flatMap((i) =>
            instrument({
              exchange: 'gateio',
              market: 'spot',
              symbol: id(i.id),
              base: id(i.base),
              quote: id(i.quote),
              price: prices.get(id(i.id)),
              tick: quantum(i.precision!),
              step: quantum(i.amount_precision!),
              multiplier: 1,
              minSize: i.min_base_amount,
              minNotional: i.min_quote_amount,
            }),
          ),
        ...contracts
          .filter((i) => i.type === 'direct' && !i.in_delisting)
          .flatMap((i) =>
            instrument({
              exchange: 'gateio',
              market: 'perp',
              symbol: id(i.name),
              base: id(i.name).split('_')[0]!,
              quote: 'USDT',
              price: i.mark_price,
              tick: i.order_price_round!,
              step: i.enable_decimal ? i.order_size_min! : 1,
              multiplier: i.quanto_multiplier!,
              minSize: i.order_size_min,
            }),
          ),
      ];
    },
    async account(markets) {
      const account = new Book('gateio', markets);
      const [spot, fut, positions, groups, orders] = await Promise.all([
        client.getSpotAccounts(),
        client.getFuturesAccount({ settle }),
        numbered(
          (page) =>
            client.getFuturesPositions({ settle, holding: true, limit: 100, offset: (page - 1) * 100 }),
          100,
        ),
        client.getSpotOpenOrders({ account: 'spot', limit: 100 }),
        numbered(
          (page) => client.getFuturesOrders({ settle, status: 'open', limit: 100, offset: (page - 1) * 100 }),
          100,
        ),
      ]);
      spot.forEach((x) => account.balance(id(x.currency), x.available!, x.locked!));
      account.balance(fut.currency, fut.available, sub(fut.total, fut.available));
      positions.forEach((x) =>
        account.position({
          symbol: id(x.contract),
          signedSize: x.size!,
          entry: x.entry_price!,
          pnl: x.unrealised_pnl,
          leverage: x.leverage,
          liquidation: x.liq_price,
          mode: x.mode,
        }),
      );
      for (const g of groups) {
        const list =
          g.total > g.orders.length
            ? await numbered(
                (page) =>
                  client.getSpotOrders({ currency_pair: g.currency_pair, status: 'open', page, limit: 100 }),
                100,
              )
            : g.orders;
        list.forEach((x) => {
          const quote = x.type === 'market' && x.side === 'buy';
          const filled = quote ? x.filled_total : x.filled_amount;
          account.order({
            market: 'spot',
            symbol: x.currency_pair,
            orderId: id(x.id),
            clientId: x.text,
            direction: x.side,
            type: x.type ?? 'limit',
            price: x.price ?? null,
            quantity: x.amount,
            filled: filled ?? sub(x.amount, x.left!),
            reduceOnly: false,
            time: x.create_time_ms,
            quantityUnit: quote ? 'quote' : 'base',
          });
        });
      }
      orders.forEach((x) =>
        account.order({
          market: 'perp',
          symbol: x.contract,
          orderId: id(x.id),
          clientId: x.text,
          direction: dec(x.size).gt(0) ? 'buy' : 'sell',
          type: 'limit',
          price: x.price ?? null,
          quantity: abs(x.size),
          filled: sub(abs(x.size), abs(x.left!)),
          reduceOnly: x.is_reduce_only ?? x.reduce_only ?? false,
          time: x.create_time && x.create_time * 1000,
        }),
      );
      return account;
    },
    async cancel(o) {
      return id(
        (
          await (o.market === 'spot'
            ? client.cancelSpotOrder({ order_id: o.orderId, currency_pair: o.symbol })
            : client.cancelFuturesOrder({ settle, order_id: o.orderId }))
        ).id,
      );
    },
  };
}
