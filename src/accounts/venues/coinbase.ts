import type { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { dec, matches } from '../model.js';
import { Book, id, instrument, mid, numbered, pages, signed, sub, type Driver } from './common.js';
const currency = 'USDC';
export function coinbase(spotClient: CBAdvancedTradeClient, perpClient: CBAdvancedTradeGlobalClient): Driver {
  return {
    async markets(selection = {}) {
      const [spot, contracts, tickers] = await Promise.all([
        numbered(
          async (page) =>
            (
              await spotClient.getPublicProducts({
                product_type: 'SPOT',
                limit: 250,
                offset: (page - 1) * 250,
              })
            ).products,
          250,
        ),
        perpClient.getInstruments({ currency, kind: 'future' }),
        perpClient.getBookSummaryByCurrency({ currency, kind: 'future' }),
      ]);
      const marks = new Map(tickers.map((x) => [x.instrument_name, x.mark_price]));
      const spotRules = [];
      for (const i of spot) {
        if (
          i.trading_disabled ||
          i.is_disabled ||
          !matches(selection, {
            exchange: 'coinbase',
            market: 'spot',
            symbol: i.product_id,
            base: i.base_currency_id,
          })
        )
          continue;
        let price = i.mid_market_price;
        if (!price || !dec(price).gt(0)) {
          const { pricebook } = await spotClient.getPublicProductBook({ product_id: i.product_id, limit: 1 });
          price = mid(pricebook.bids[0]?.price, pricebook.asks[0]?.price);
        }
        spotRules.push(
          ...instrument({
            exchange: 'coinbase',
            market: 'spot',
            symbol: i.product_id,
            base: i.base_currency_id,
            quote: i.quote_currency_id,
            price,
            tick: i.price_increment || i.quote_increment,
            step: i.base_increment,
            multiplier: 1,
            minSize: i.base_min_size,
            minNotional: i.quote_min_size,
          }),
        );
      }
      return [
        ...spotRules,
        ...contracts
          .filter(
            (i) =>
              i.is_active &&
              i.instrument_type === 'linear' &&
              i.settlement_currency === currency &&
              i.settlement_period === 'perpetual',
          )
          .flatMap((i) => {
            const rules = instrument({
              exchange: 'coinbase',
              market: 'perp',
              symbol: i.instrument_name,
              base: i.base_currency,
              quote: currency,
              price: marks.get(i.instrument_name),
              tick: i.tick_size,
              step: dec(i.qty_tick_size ?? i.contract_size)
                .div(i.contract_size)
                .toFixed(),
              multiplier: i.contract_size,
              minSize: dec(i.min_trade_amount).div(i.contract_size).toFixed(),
            });
            const bands = i.tick_size_steps;
            const ticks = (Array.isArray(bands) ? bands : bands ? [bands] : []).map((b) => ({
              above: dec(b.above_price).toFixed(),
              tick: dec(b.tick_size).toFixed(),
            }));
            return rules.map((m) => ({ ...m, ticks }));
          }),
      ];
    },
    async account(markets) {
      const account = new Book('coinbase', markets);
      const [accounts, wallet, positions, orders, futures] = await Promise.all([
        pages(async (cursor) => {
          const r = await spotClient.getAccounts({ cursor, limit: 250 });
          return { rows: r.accounts, next: r.has_next ? id(r.cursor) : undefined };
        }),
        perpClient.getAccountSummary({ currency }),
        perpClient.getPositions({ currency, kind: 'future' }),
        pages(async (cursor) => {
          const r = await spotClient.getOrders({ product_type: 'SPOT', order_status: ['OPEN'], cursor });
          return { rows: r.orders, next: r.has_next ? id(r.cursor) : undefined };
        }),
        perpClient.getOpenOrdersByCurrency({ currency, kind: 'future' }),
      ]);
      accounts.forEach((x) => account.balance(x.currency, x.available_balance.value, x.hold.value));
      account.balance(currency, wallet.available_funds, sub(wallet.balance, wallet.available_funds));
      const rule = (symbol: string) => {
        const i = markets.find((m) => m.market === 'perp' && m.symbol === symbol);
        if (!i) throw new Error('Missing Coinbase perpetual rules');
        return i;
      };
      positions
        .filter((x) => x.instrument_name.endsWith('_USDC-PERPETUAL') && x.direction !== 'zero')
        .forEach((x) =>
          account.position({
            symbol: x.instrument_name,
            signedSize: signed(
              dec(x.size_currency!).div(rule(x.instrument_name).multiplier).toFixed(),
              x.direction,
            ),
            entry: x.average_price,
            pnl: x.floating_profit_loss_usd ?? x.floating_profit_loss,
            leverage: x.leverage,
            liquidation: x.estimated_liquidation_price,
          }),
        );
      orders.forEach((x) => {
        const cfg = Object.values(x.order_configuration).find((v) => v && typeof v === 'object');
        if (!cfg) throw new Error('Unknown Coinbase order configuration');
        const inQuote = Boolean(cfg.quote_size && (!cfg.base_size || x.size_in_quote));
        account.order({
          market: 'spot',
          symbol: x.product_id,
          orderId: x.order_id,
          clientId: x.client_order_id,
          direction: x.side,
          type: x.order_type,
          price: cfg.limit_price ?? null,
          quantity: inQuote ? cfg.quote_size : cfg.base_size,
          filled: inQuote ? x.filled_value : x.filled_size,
          reduceOnly: false,
          time: x.created_time,
          quantityUnit: inQuote ? 'quote' : 'base',
        });
      });
      futures
        .filter((x) => x.instrument_name.endsWith('_USDC-PERPETUAL'))
        .forEach((x) =>
          account.order({
            market: 'perp',
            symbol: x.instrument_name,
            orderId: x.order_id,
            clientId: x.label,
            direction: x.direction,
            type: x.order_type,
            price: x.price == null || x.price === 'market_price' ? null : x.price,
            quantity: dec(x.amount!).div(rule(x.instrument_name).multiplier).toFixed(),
            filled: dec(x.filled_amount ?? 0)
              .div(rule(x.instrument_name).multiplier)
              .toFixed(),
            reduceOnly: x.reduce_only ?? false,
            time: x.creation_timestamp,
          }),
        );
      return account;
    },
    async cancel(o) {
      if (o.market === 'perp') return id((await perpClient.cancelOrder({ order_id: o.orderId })).order_id);
      const r = (await spotClient.cancelOrders({ order_ids: [o.orderId] })).results[0];
      if (!r?.success) throw new Error('Coinbase cancel rejected');
      return id(r.order_id);
    },
  };
}
