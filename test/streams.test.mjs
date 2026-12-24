import test from 'node:test';
import assert from 'node:assert/strict';
import { once, on } from 'node:events';
import { createServer } from 'node:http';
import { streaming } from '../dist/streams/http.js';
import { config } from '../dist/config.js';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { MainClient, USDMClient } from 'binance';
import { WebsocketClient } from '@siebly/hyperliquid-api';
import { connect } from '../scripts/client.mjs';
import { MarketSession } from '../dist/streams/market.js';

const prefix = ['--import', fileURLToPath(new URL('./fixture.mjs', import.meta.url)), 'dist/cli.js'];
const sub = {
  exchange: 'binance',
  symbol: 'BTC/USDT',
  market: 'spot',
  channels: ['bbo', 'orderbook', 'trades'],
  intervalMs: 500,
  depth: 1,
};

async function openSocket(url, headers) {
  const ws = new WebSocket(url.replace(/^http/, 'ws') + '/v1/ws/market', { headers });
  const messages = on(ws, 'message', { signal: AbortSignal.timeout(10000) });
  await once(ws, 'open');
  return {
    ws,
    send: (op, params) => ws.send(JSON.stringify({ op, ...params })),
    next: async () => JSON.parse((await messages.next()).value[0].toString()),
  };
}

test(
  'SSE and WebSocket validate bearer auth, normalize channels and close active clients on shutdown',
  { timeout: 20000 },
  async (t) => {
    const token = randomBytes(32).toString('hex');
    const headers = { Authorization: 'Bearer ' + token };
    const server = await connect('http', {
      prefix,
      env: { SIEBLY_BRIDGE_TOKEN: token },
      args: ['--exchanges', 'binance'],
    });
    t.after(() => server.close());
    const path = '/v1/stream/market?exchange=binance&symbol=BTC%2FUSDT';
    assert.equal((await server.http(path)).status, 401);
    for (const extra of [
      '&depth=51',
      '&depth=0',
      '&intervalMs=10001',
      '&channels=private',
      '&market=perp',
      '&extra=1',
      '&exchange=binance',
    ]) {
      assert.equal((await server.http(path + extra, undefined, headers)).status, 400);
    }
    assert.equal((await server.http(path.replace('binance', 'bybit'), undefined, headers)).status, 403);
    const unauthorized = new WebSocket(server.url.replace(/^http/, 'ws') + '/v1/ws/market');
    const [, response] = await once(unauthorized, 'unexpected-response');
    assert.equal(response.statusCode, 401);
    response.resume();
    const res = await server.http(path + '&channels=bbo,orderbook,trades&depth=1', undefined, headers);
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('connection'), 'keep-alive');
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function frame() {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read();
        assert.equal(done, false);
        buffer += value;
      }
      const end = buffer.indexOf('\n\n');
      const [event, data] = buffer.slice(0, end).split('\n');
      buffer = buffer.slice(end + 2);
      return [event.slice(7), JSON.parse(data.slice(6))];
    }
    assert.equal((await frame())[0], 'ready');
    const events = {};
    while (Object.keys(events).length < 3) {
      const [type, event] = await frame();
      assert.equal(type, 'market');
      assert.equal(event.source, event.channel === 'trades' ? 'ws' : 'poll');
      assert.equal(event.symbol, 'BTC/USDT');
      events[event.channel] = event.data;
    }
    assert.deepEqual(events.orderbook, { depth: 1, bids: [['99', '1']], asks: [['101', '1']] });
    assert.deepEqual(events.bbo, {
      bidPrice: '99',
      bidSize: '1',
      askPrice: '101',
      askSize: '1',
      midPrice: '100',
      spreadBps: '200',
    });
    assert.deepEqual(events.trades, {
      tradeId: '9007199254740993',
      price: '99',
      quantity: '0.1234567890123456789',
      side: 'sell',
      timestamp: '1700000000000',
    });
    await reader.cancel();

    const { ws, send, next } = await openSocket(server.url, headers);
    send('ping');
    assert.equal((await next()).type, 'pong');
    send('subscribe', { ...sub, depth: 80 });
    assert.equal((await next()).type, 'error');
    send('subscribe', sub);
    assert.equal((await next()).type, 'subscribed');
    const channels = new Set();
    while (channels.size < 3) {
      const event = await next();
      assert.equal(event.type, 'market');
      assert.deepEqual(event.data, events[event.channel]);
      channels.add(event.channel);
    }
    send('unsubscribe', { ...sub, channels: ['trades', 'orderbook'] });
    assert.equal((await next()).type, 'unsubscribed');
    assert.equal((await next()).channel, 'bbo');
    const closed = once(ws, 'close');
    await server.close();
    assert.equal((await closed)[0], 1001);
  },
);

test('polling recovers from upstream failure, de-duplicates overlapping prints and aborts in-flight SDK reads', async (t) => {
  let reads = 0,
    pending,
    lastSignal;
  t.mock.method(USDMClient.prototype, 'getRecentTrades', function () {
    lastSignal = this.globalRequestOptions.signal;
    if (++reads === 1) throw new Error('SDK details must stay private');
    if (reads === 4)
      return new Promise((resolve) => {
        pending = resolve;
      });
    return [{ id: 8, price: '11', qty: '2', isBuyerMaker: false, time: 1700000000000 }];
  });
  const frames = [];
  const session = new MarketSession((type, payload) => frames.push([type, payload]));
  t.after(() => session.close());
  const r = { ...sub, market: 'linear', channels: ['trades'], intervalMs: 5 };
  session.update(r, true);
  for (let i = 0; i < 200 && !pending; i++) await delay(5);
  assert.equal(typeof pending, 'function');
  assert.deepEqual(
    frames.map(([type]) => type),
    ['error', 'market'],
  );
  assert.doesNotMatch(JSON.stringify(frames), /SDK details/);
  session.update(r, false);
  assert.equal(lastSignal.aborted, true);
  pending([{ id: 9, price: '11', qty: '2', isBuyerMaker: true, time: 1700000000001 }]);
  await delay(30);
  assert.equal(reads, 4);
  assert.equal(frames.length, 2);
});

test('native SDK subscriptions deliver snapshots and prints and release each upstream on unsubscribe', async (t) => {
  const clients = [];
  t.mock.method(WebsocketClient.prototype, 'subscribe', async function (request) {
    clients.push([this, request]);
  });
  const close = t.mock.method(WebsocketClient.prototype, 'close', () => {});
  const frames = [];
  const session = new MarketSession((type, payload) => frames.push([type, payload]));
  t.after(() => session.close());
  const r = { ...sub, exchange: 'hyperliquid', market: 'linear', symbol: 'BTC/USDC' };
  session.update(r, true);
  await Promise.resolve();
  const [[book, bookTopic], [trades, tradeTopic]] = clients;
  assert.deepEqual(
    [bookTopic, tradeTopic],
    [
      { type: 'l2Book', coin: 'BTC' },
      { type: 'trades', coin: 'BTC' },
    ],
  );
  book.emit('message', {
    channel: 'l2Book',
    data: { coin: 'BTC', levels: [[{ px: '1', sz: '2' }], [{ px: '2', sz: '3' }]] },
  });
  trades.emit('message', {
    channel: 'trades',
    data: [{ coin: 'BTC', tid: 5, time: 123, px: '1', sz: '2', side: 'A' }],
  });
  assert.deepEqual(
    frames.map(([, p]) => [p.channel, p.source]),
    [
      ['orderbook', 'ws'],
      ['bbo', 'ws'],
      ['trades', 'ws'],
    ],
  );
  assert.equal(frames[2][1].data.side, 'sell');
  session.update({ ...r, channels: ['trades'] }, false);
  assert.equal(close.mock.callCount(), 1);
  session.close();
  assert.equal(close.mock.callCount(), 2);
});

test('subscription limit applies atomically to unique channels and releases capacity', () => {
  const session = new MarketSession(() => {});
  try {
    for (let i = 0; i < 6; i++) session.update({ ...sub, symbol: 'A' + i + '/USD' }, true);
    assert.throws(() => session.update(sub, true), /Subscription limit/);
    const two = { ...sub, channels: ['bbo', 'trades'] };
    session.update(two, true);
    session.update(two, true);
    assert.throws(() => session.update(sub, true), /Subscription limit/);
    session.update({ ...sub, symbol: 'A0/USD' }, false);
    session.update(sub, true);
  } finally {
    session.close();
  }
});

test(
  'disconnecting an SSE reader or WebSocket cancels its pending upstream HTTP request',
  { timeout: 5000 },
  async (t) => {
    let readStarted;
    t.mock.method(MainClient.prototype, 'getOrderBook', function () {
      const { signal } = this.globalRequestOptions;
      readStarted(signal);
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    });
    const streams = streaming(config(['--http']));
    const server = createServer((req, res) => streams.sse(req, res));
    streams.attach(server, () => true, new Set(['host', 'connection']));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      streams.close();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    });
    const url = 'http://127.0.0.1:' + server.address().port;
    let read = new Promise((resolve) => {
      readStarted = resolve;
    });
    const response = await fetch(url + '/v1/stream/market?exchange=binance&symbol=BTC%2FUSDT');
    const stopSse = once(await read, 'abort');
    await response.body.cancel();
    await stopSse;

    read = new Promise((resolve) => {
      readStarted = resolve;
    });
    const { ws, send } = await openSocket(url);
    send('subscribe', { ...sub, channels: ['bbo'] });
    const stopWs = once(await read, 'abort');
    ws.close();
    await stopWs;
  },
);
