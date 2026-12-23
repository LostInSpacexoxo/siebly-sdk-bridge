import type { SpotClient, FuturesClient } from '@siebly/htx-api';
import { Book, id, instrument, mid, numbered, pages, quantum, signed, sub, type Driver } from './common.js';
export function htx(spotClient: SpotClient, perpClient: FuturesClient): Driver {
  return {
    async markets() {
      const [spot, t, contracts, m] = await Promise.all([
        spotClient.getMarketSymbolsSettings(),
        spotClient.getTickers(),
        perpClient.getLinearSwapContractInfo(),
        perpClient.getLinearSwapTickers({ business_type: 'swap' }),
      ]);
      const mids = new Map(t.data.map((x) => [x.symbol, mid(x.bid, x.ask)]));
      const marks = new Map(m.ticks.map((x) => [x.contract_code, mid(x.bid?.[0], x.ask?.[0])]));
      return [
        ...spot.data
          .filter((i) => i.state === 'online')
          .flatMap((i) =>
            instrument({
              exchange: 'htx',
              market: 'spot',
              symbol: i.symbol,
              base: i.bc!.toUpperCase(),
              quote: i.qc!.toUpperCase(),
              price: mids.get(i.symbol),
              tick: quantum(i.pp!),
              step: quantum(i.ap!),
              multiplier: 1,
              minSize: i.lominoa ?? i.minoa,
              minNotional: i.minov,
            }),
          ),
        ...contracts.data
          .filter((i) => i.contract_status === 1 && i.contract_code.endsWith('-USDT'))
          .flatMap((i) =>
            instrument({
              exchange: 'htx',
              market: 'perp',
              symbol: i.contract_code,
              base: i.symbol,
              quote: 'USDT',
              price: marks.get(i.contract_code),
              tick: i.price_tick,
              step: 1,
              multiplier: i.contract_size,
            }),
          ),
      ];
    },
    async account(markets) {
      const account = new Book('htx', markets);
      const [accounts, wallet, pos, orders, isolatedWallet, isolatedPositions, isolatedOrders] =
        await Promise.all([
          spotClient.getAccounts(),
          perpClient.getLinearSwapCrossAccountInfo(),
          perpClient.getLinearSwapCrossPositions(),
          numbered(
            async (page) =>
              (await perpClient.getLinearSwapCrossOpenOrders({ page_index: page, page_size: 50 })).data
                .orders,
            50,
          ),
          perpClient.getLinearSwapIsolatedAccountInfo(),
          perpClient.getLinearSwapIsolatedPositions(),
          numbered(
            async (page) =>
              (await perpClient.getLinearSwapIsolatedOpenOrders({ page_index: page, page_size: 50 })).data
                .orders,
            50,
          ),
        ]);
      for (const spotAccount of accounts.data.filter((x) => x.type === 'spot' && x.state === 'working')) {
        const a = await spotClient.getAccountBalance({ accountId: spotAccount.id });
        a.data.list.forEach((x) =>
          account.balance(
            x.currency.toUpperCase(),
            x.type === 'trade' ? x.balance : 0,
            x.type === 'trade' ? 0 : x.balance,
          ),
        );
        const rows = await pages(async (from) => {
          const r = (
            await spotClient.getOpenOrders({
              'account-id': id(spotAccount.id),
              size: 500,
              from,
              direct: 'next',
            })
          ).data;
          return { rows: r, next: r.length === 500 ? id(r.at(-1)?.id) : undefined };
        });
        rows.forEach((x) =>
          account.order({
            market: 'spot',
            symbol: x.symbol,
            orderId: id(x.id),
            clientId: x['client-order-id'],
            direction: x.type.split('-')[0]!,
            type: x.type,
            price: x.price ?? null,
            quantity: x.amount!,
            filled: x.type === 'buy-market' ? x['filled-cash-amount'] : x['filled-amount'],
            reduceOnly: false,
            time: x['created-at'],
            quantityUnit: x.type === 'buy-market' ? 'quote' : 'base',
          }),
        );
      }
      [...wallet.data, ...isolatedWallet.data]
        .filter((x) => x.margin_asset === 'USDT')
        .forEach((x) =>
          account.balance(x.margin_asset, x.withdraw_available, sub(x.margin_static, x.withdraw_available)),
        );
      [
        ...pos.data.map((row) => ({ row, margin: 'cross' })),
        ...isolatedPositions.data.map((row) => ({ row, margin: 'isolated' })),
      ]
        .filter(({ row }) => row.contract_code.endsWith('-USDT'))
        .forEach(({ row: x, margin }) =>
          account.position({
            symbol: x.contract_code,
            signedSize: signed(x.volume, x.direction),
            entry: x.cost_open,
            pnl: x.profit_unreal,
            leverage: x.lever_rate,
            liquidation: x.liquidation_price,
            mode: x.position_mode + '/' + x.lever_rate + '/' + margin,
          }),
        );
      [
        ...orders.map((row) => ({ row, mode: 'cross' as const })),
        ...isolatedOrders.map((row) => ({ row, mode: 'isolated' as const })),
      ]
        .filter(({ row }) => row.contract_code.endsWith('-USDT'))
        .forEach(({ row: x, mode }) =>
          account.order({
            market: 'perp',
            symbol: x.contract_code,
            orderId: id(x.order_id_str ?? x.order_id),
            clientId: x.client_order_id == null ? null : id(x.client_order_id),
            direction: x.direction,
            type: x.order_price_type,
            price: x.price,
            quantity: x.volume,
            filled: x.trade_volume,
            reduceOnly: x.reduce_only === 1 || x.offset === 'close',
            time: x.created_at,
            marginMode: mode,
          }),
        );
      return account;
    },
    async cancel(o) {
      if (o.market === 'spot')
        return id((await spotClient.cancelOrderById({ orderId: o.orderId, symbol: o.symbol })).data);
      const params = { contract_code: o.symbol, order_id: o.orderId };
      const r = await (o.marginMode === 'isolated'
        ? perpClient.cancelLinearSwapIsolatedOrder(params)
        : perpClient.cancelLinearSwapCrossOrder(params));
      if (r.data.successes !== o.orderId) throw new Error('HTX cancel rejected');
      return o.orderId;
    },
  };
}
