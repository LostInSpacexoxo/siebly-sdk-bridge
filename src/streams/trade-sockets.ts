import { z } from 'zod';
import { WebsocketClient as Binance } from 'binance';
import { WebsocketClientV2 as Bitget } from 'bitget-api';
import { WebsocketClient as Bybit } from 'bybit-api';
import { WebsocketClient as Coinbase } from 'coinbase-api';
import { WebsocketClient as Gate } from 'gateio-api';
import type { ExchangeId } from '../orders/types.js';
import { trade } from './trades.js';

const str = z.string();
const id = z.union([str, z.int()]);
const binancePrint = z.object({
  e: z.literal('trade'),
  s: str,
  t: id,
  p: str,
  q: str,
  T: id,
  m: z.boolean(),
});
const bitgetPrints = z.object({ tradeId: id, price: str, size: str, side: str, ts: id }).array();
const bybitPrints = z.object({ s: str, i: id, p: str, v: str, S: str, T: id }).array();
const coinbasePrint = z.object({
  product_id: str,
  trade_id: id,
  price: str,
  size: str,
  side: z.enum(['BUY', 'SELL']),
  time: str,
});
const coinbaseEvents = z.object({ trades: coinbasePrint.array() }).array();
const gatePrint = z.object({
  currency_pair: str,
  id,
  price: str,
  amount: str,
  side: str,
  create_time_ms: id,
});

type Print = ReturnType<typeof trade>;
interface Socket {
  on(event: 'exception', listener: () => void): unknown;
  closeAll(force?: boolean): void;
}

// These topics carry individual fills with decimal text sizes and prices.
// Reject unsafe JSON numeric IDs and use the SDK's lossless REST history on failure.
export function tradeSocket(
  exchange: ExchangeId,
  symbol: string,
  spot: boolean,
  signal: AbortSignal,
  publish: (rows: Print[]) => void,
  error: () => void,
  poll: () => void,
) {
  function listen(ws: Socket, subscribe: () => unknown) {
    let active = true;
    function close() {
      if (!active) return;
      active = false;
      signal.removeEventListener('abort', close);
      clearTimeout(deadline);
      ws.closeAll(true);
    }
    function fallback() {
      if (!active || signal.aborted) return;
      close();
      error();
      poll();
    }
    // Covers a stalled upgrade or a silently rejected topic. Once data arrives,
    // the SDK owns reconnect and resubscription.
    const deadline = setTimeout(fallback, 10000);
    signal.addEventListener('abort', close, { once: true });
    ws.on('exception', () => queueMicrotask(fallback));

    queueMicrotask(async () => {
      if (!active) return;
      try {
        const result = subscribe();
        await Promise.all(Array.isArray(result) ? result : [result]);
      } catch {
        fallback();
      }
    });
    return (decode: () => Print[]) => {
      if (!active) return;
      try {
        const rows = decode();
        if (rows.length) clearTimeout(deadline);
        publish(rows);
      } catch {
        queueMicrotask(fallback);
      }
    };
  }
  switch (exchange) {
    case 'binance': {
      if (!spot) return false;
      const ws = new Binance({});
      const push = listen(ws, () => ws.subscribeSpotTrades(symbol));
      ws.on('message', (message) =>
        push(() => {
          const r = binancePrint.parse(message);
          return r.s === symbol ? [trade(r.t, r.p, r.q, r.m ? 'sell' : 'buy', r.T)] : [];
        }),
      );
      break;
    }
    case 'bybit': {
      const ws = new Bybit({});
      const topic = 'publicTrade.' + symbol;
      const push = listen(ws, () => ws.subscribeV5(topic, spot ? 'spot' : 'linear'));
      ws.on('update', (m) => {
        if (m.topic === topic)
          push(() =>
            bybitPrints
              .parse(m.data)
              .filter((r) => r.s === symbol)
              .map((r) => trade(r.i, r.p, r.v, r.S, r.T)),
          );
      });
      break;
    }
    case 'bitget': {
      const ws = new Bitget({});
      const push = listen(ws, () => ws.subscribeTopic(spot ? 'SPOT' : 'USDT-FUTURES', 'trade', symbol));
      ws.on('update', (m) => {
        if (m.arg?.channel === 'trade' && m.arg.instId === symbol)
          push(() => bitgetPrints.parse(m.data).map((r) => trade(r.tradeId, r.price, r.size, r.side, r.ts)));
      });
      break;
    }
    case 'coinbase': {
      if (!spot) return false;
      const ws = new Coinbase({});
      const push = listen(ws, () =>
        ws.subscribe({ topic: 'market_trades', payload: { product_ids: [symbol] } }, 'advTradeMarketData'),
      );
      ws.on('update', (m) => {
        if (m.channel === 'market_trades')
          push(() =>
            coinbaseEvents
              .parse(m.events)
              .flatMap(({ trades }) =>
                trades
                  .filter((r) => r.product_id === symbol)
                  .map((r) =>
                    trade(r.trade_id, r.price, r.size, r.side === 'BUY' ? 'sell' : 'buy', Date.parse(r.time)),
                  ),
              ),
          );
      });
      break;
    }
    case 'gateio': {
      if (!spot) return false;
      const ws = new Gate({});
      const push = listen(ws, () => ws.subscribe({ topic: 'spot.trades', payload: [symbol] }, 'spotV4'));
      ws.on('update', (m) => {
        if (m.channel === 'spot.trades')
          push(() => {
            const r = gatePrint.parse(m.result);
            return r.currency_pair === symbol
              ? [trade(r.id, r.price, r.amount, r.side, r.create_time_ms)]
              : [];
          });
      });
      break;
    }
    default:
      return false;
  }
  return true;
}
