import { WebsocketClient } from '@siebly/hyperliquid-api';
import type { z } from 'zod';
import { normalizeBook, orderBook } from '../books/market.js';
import type { Config } from '../config.js';
import { streamChannel, streamInput } from '../contracts.js';
import { Fault, invalid } from '../errors.js';
import { clientPool } from '../market/clients.js';
import { marketTransport } from '../market/transport.js';
import { D } from '../orders/rounding.js';
import { toExchangeSymbol } from '../orders/symbols.js';
import { pairFor } from '../trading.js';
import { tradeSocket } from './trade-sockets.js';
import { contractUnit, recentTrades, trade } from './trades.js';

export type Channel = z.infer<typeof streamChannel>;
export type Subscription = z.output<typeof streamInput>;
type Source = 'poll' | 'ws';
export type Emit = (type: 'market' | 'error', payload: Record<string, unknown>) => void;

export function subscription(value: unknown, cfg: Config): Subscription {
  const parsed = streamInput.safeParse(value);
  if (!parsed.success) throw invalid();
  const r = parsed.data;
  if (!cfg.enabled.includes(r.exchange))
    throw new Fault(-32001, 'Exchange disabled', 403, { kind: 'disabled', exchange: r.exchange });
  try {
    const pair = pairFor(r.symbol, r.market === 'spot' ? 'spot' : 'perp');
    toExchangeSymbol(r.exchange, pair);
    return { ...r, symbol: pair.base + '/' + pair.quote, channels: [...new Set(r.channels)] };
  } catch {
    throw invalid();
  }
}

function startFeed(req: Subscription, channels: Set<Channel>, emit: Emit, signal: AbortSignal) {
  const { exchange, symbol, market, depth } = req;
  const pair = pairFor(symbol, market === 'spot' ? 'spot' : 'perp');
  const prints = channels.has('trades');
  const client = clientPool(signal);
  let unit: string | undefined;
  let timer: NodeJS.Timeout;
  let upstream: WebsocketClient | undefined;
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timer);
      upstream?.close();
    },
    { once: true },
  );

  function send(channel: Channel, source: Source, data: unknown) {
    if (!signal.aborted && channels.has(channel))
      emit('market', { channel, exchange, symbol, market, source, ts: Date.now(), data });
  }
  function failed(channel: Channel) {
    if (!signal.aborted)
      emit('error', {
        channel,
        exchange,
        symbol,
        market,
        ts: Date.now(),
        error: 'Exchange feed unavailable',
      });
  }
  function bookUpdate(book: Awaited<ReturnType<typeof orderBook>>, source: Source) {
    const { bids, asks, midpoint, spreadBps } = book;
    send('orderbook', source, { depth, bids, asks });
    if (!channels.has('bbo')) return;
    if (!midpoint || !spreadBps) return failed('bbo');
    send('bbo', source, {
      bidPrice: bids[0][0],
      bidSize: bids[0][1],
      askPrice: asks[0][0],
      askSize: asks[0][1],
      midPrice: midpoint,
      spreadBps,
    });
  }

  // Poll windows overlap. Keep their IDs across polls and SDK reconnects.
  const seen = new Set<string>();
  function tradeUpdates(rows: ReturnType<typeof trade>[], source: Source) {
    for (const row of rows.sort((a, b) => new D(a.timestamp).cmp(b.timestamp))) {
      if (seen.has(row.tradeId)) continue;
      seen.add(row.tradeId);
      send('trades', source, row);
    }
    while (seen.size > 4096) seen.delete(seen.values().next().value!);
  }
  async function poll() {
    try {
      if (prints) {
        unit ??= await contractUnit(client, exchange, pair);
        if (!signal.aborted) tradeUpdates(await recentTrades(client, exchange, pair, unit), 'poll');
      } else {
        bookUpdate(await orderBook(exchange, pair, depth, signal), 'poll');
      }
    } catch {
      channels.forEach(failed);
    } finally {
      if (!signal.aborted) timer = setTimeout(poll, req.intervalMs);
    }
  }

  async function native() {
    let active = true;
    function fallback() {
      if (!active || signal.aborted) return;
      active = false;
      clearTimeout(timer);
      upstream?.close();
      upstream = undefined;
      channels.forEach(failed);
      void poll();
    }
    try {
      const instrument = toExchangeSymbol(exchange, pair);
      const coin =
        pair.market === 'spot'
          ? (await client('hyperliquid').resolveAsset(instrument)).canonicalName
          : instrument;
      if (signal.aborted) return;
      upstream = new WebsocketClient({ requestOptions: { ...marketTransport, signal } });
      timer = setTimeout(fallback, 10000);
      upstream.on('exception', () => queueMicrotask(fallback));
      upstream.on('reconnecting', () => channels.forEach(failed));
      upstream.on('message', (event) => {
        if (signal.aborted || !active) return;
        try {
          if (prints && event.channel === 'trades') {
            clearTimeout(timer);
            tradeUpdates(
              event.data
                .filter((t) => t.coin === coin)
                .map((t) => trade(t.tid, t.px, t.sz, t.side === 'B' ? 'buy' : 'sell', t.time)),
              'ws',
            );
          } else if (!prints && event.channel === 'l2Book' && event.data.coin === coin) {
            clearTimeout(timer);
            const [bids, asks] = event.data.levels.map((levels) => levels.map((r) => [r.px, r.sz] as const));
            bookUpdate(normalizeBook(exchange, pair, depth, { ...pair, bids, asks, instrument: coin }), 'ws');
          }
        } catch {
          queueMicrotask(fallback);
        }
      });
      // The SDK restores subscriptions after a connected feed drops.
      await upstream.subscribe({ type: prints ? 'trades' : 'l2Book', coin });
    } catch {
      fallback();
    }
  }
  if (exchange === 'hyperliquid') return void native();
  if (
    prints &&
    tradeSocket(
      exchange,
      toExchangeSymbol(exchange, pair),
      pair.market === 'spot',
      signal,
      (rows) => tradeUpdates(rows, 'ws'),
      () => failed('trades'),
      poll,
    )
  )
    return;
  void poll();
}

// BBO and depth use the same snapshot reader. Each channel has its own identity
// for partial unsubscribe and the per-socket limit.
export class MarketSession {
  private feeds = new Map<string, { controller: AbortController; channels: Set<Channel> }>();
  private topics = new Map<string, string>();

  constructor(private emit: Emit) {}

  update(req: Subscription, subscribe: boolean) {
    const instrument = [req.exchange, req.market, req.symbol].join(':');
    const changes = req.channels.filter((c) => this.topics.has(instrument + ':' + c) !== subscribe);
    if (subscribe && this.topics.size + changes.length > 20)
      throw new Fault(-32602, 'Subscription limit exceeded', 400, { kind: 'subscription_limit' });
    for (const channel of changes) {
      const topic = instrument + ':' + channel;
      if (subscribe) {
        const key = [instrument, channel === 'trades' ? 'trades' : 'book', req.depth, req.intervalMs].join(
          ':',
        );
        this.topics.set(topic, key);
        const feed = this.feeds.get(key);
        if (feed) feed.channels.add(channel);
        else {
          const controller = new AbortController();
          const channels = new Set([channel]);
          this.feeds.set(key, { controller, channels });
          // Finish applying all channels and acknowledge before publishing data.
          queueMicrotask(() => {
            if (!controller.signal.aborted) startFeed(req, channels, this.emit, controller.signal);
          });
        }
      } else {
        const key = this.topics.get(topic)!;
        const feed = this.feeds.get(key)!;
        this.topics.delete(topic);
        feed.channels.delete(channel);
        if (!feed.channels.size) {
          feed.controller.abort();
          this.feeds.delete(key);
        }
      }
    }
  }
  close() {
    for (const feed of this.feeds.values()) feed.controller.abort();
    this.feeds.clear();
    this.topics.clear();
  }
}
