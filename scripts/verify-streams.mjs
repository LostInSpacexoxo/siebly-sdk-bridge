// Live public Spot Testnet reads through the pinned Binance SDK.
import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { connect } from './client.mjs';

const file = (path) => fileURLToPath(new URL(path, import.meta.url));
const bridge = await connect('http', {
  prefix: ['--require', file('./binance-testnet.cjs'), file('../dist/cli.js')],
  args: ['--exchanges', 'binance'],
});
const instrument = { exchange: 'binance', symbol: 'BTC/USDT', market: 'spot' };
let ws;
try {
  const order = { ...instrument, side: 'buy', price: '50000', quantity: '0.0002' };
  const batch = await bridge.http('/v1/orders/preview-batch', {
    orders: [order, { ...order, price: '49000' }],
  });
  assert.equal(batch.status, 200);
  const { summary } = await batch.json();
  assert.equal(summary.validCount, 2);
  console.log('preview-batch summary', JSON.stringify(summary));

  const params = new URLSearchParams(instrument);
  const response = await fetch(bridge.url + '/v1/stream/market?' + params, {
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      buffer += value;
      const event = /event: market\ndata: ([^\n]+)\n\n/.exec(buffer);
      if (event) {
        assert.equal(JSON.parse(event[1]).channel, 'bbo');
        console.log(event[0].trim());
        break;
      }
    }
  } finally {
    await reader.cancel();
  }

  ws = new WebSocket(bridge.url.replace(/^http/, 'ws') + '/v1/ws/market');
  const signal = AbortSignal.timeout(20000);
  const messages = on(ws, 'message', { signal });
  await once(ws, 'open', { signal });
  const request = { ...instrument, channels: ['trades'] };
  ws.send(JSON.stringify({ op: 'subscribe', ...request }));
  let received = false;
  for await (const [raw] of messages) {
    const frame = JSON.parse(raw.toString());
    assert.notEqual(frame.type, 'error');
    if (frame.type === 'market' && !received) {
      assert.equal(frame.channel, 'trades');
      assert.equal(frame.source, 'ws');
      console.log(raw.toString());
      received = true;
      ws.send(JSON.stringify({ op: 'unsubscribe', ...request }));
    }
    if (received && frame.type === 'unsubscribed') break;
  }
} finally {
  ws?.terminate();
  await bridge.close();
}
