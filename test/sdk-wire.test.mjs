import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import axios from 'axios';
import { mapOrderToSdkPayload } from '../dist/orders/mappers.js';
import { sdkTransport } from '../dist/orders/transport.js';

const cjsAxios = createRequire(import.meta.url)('axios');
const keys = () => ({
  apiKey: 'fixture',
  apiSecret: randomBytes(32).toString('base64'),
  apiPassphrase: 'fixture',
});
const cases = {
  gateio: [{ id: '42' }, (h) => assert.equal(h.get('X-Gate-Channel-Id'), 'gateapinode')],
  kucoin: [
    { code: '200000', data: { orderId: '42' } },
    (h) => {
      assert.equal(h.get('KC-API-PARTNER'), 'NODESDK');
      assert.ok(h.get('KC-API-PARTNER-SIGN'));
    },
  ],
  coinbase: [
    { success: true, success_response: { order_id: '42' } },
    (h, b) => {
      assert.match(h.get('User-Agent'), /^cbnode\//);
      assert.match(b.client_order_id, /^cbnode/);
    },
  ],
  kraken: [{ error: [], result: { txid: ['42'] } }, (_, b) => assert.equal(b.broker, 'AA56 N84G TOOP ELJQ')],
  htx: [
    { status: 'ok', data: '42' },
    (_, b) => {
      assert.equal(b.channel_code, 'AA8568bd0c');
      assert.ok(b['client-order-id'].startsWith(b.channel_code));
    },
  ],
  binance: [{ orderId: '42' }, (_, b) => assert.match(b.newClientOrderId, /^x-C5MUFJUJ/)],
  bybit: [
    { retCode: 0, retMsg: 'OK', result: { orderId: '42' } },
    (h) => assert.equal(h.get('x-referer'), 'bybitapinode'),
  ],
  okx: [
    { code: '0', msg: '', data: [{ sCode: '0', ordId: '42' }] },
    (_, b) => assert.equal(b.tag, '159881cb7207BCDE'),
  ],
  bitget: [
    { code: '00000', data: { orderId: '42' } },
    (h) => assert.equal(h.get('X-CHANNEL-API-CODE'), 'hbnni'),
  ],
};
function intercept(t, handle) {
  const adapter = async (req) => {
    const raw = req.data ?? '';
    const body =
      typeof raw !== 'string'
        ? raw
        : raw.startsWith('{')
          ? JSON.parse(raw)
          : Object.fromEntries(new URLSearchParams(raw));
    return {
      status: 200,
      statusText: 'OK',
      headers: {},
      config: req,
      data: handle(
        req.headers,
        { ...Object.fromEntries(new URL(req.url, 'http://localhost').searchParams), ...req.params, ...body },
        req,
      ),
    };
  };
  for (const api of new Set([axios, cjsAxios])) {
    const saved = api.defaults.adapter;
    api.defaults.adapter = adapter;
    t.after(() => {
      api.defaults.adapter = saved;
    });
  }
}
for (const [exchange, [response, check]] of Object.entries(cases)) {
  test(exchange + ' preserves SDK broker attribution in the actual outgoing order', async (t) => {
    let calls = 0;
    intercept(t, (headers, body) => {
      calls++;
      check(headers, body);
      return response;
    });
    const creds = keys();
    if (exchange === 'coinbase')
      creds.apiSecret = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
        type: 'sec1',
        format: 'pem',
      });
    const mapped = mapOrderToSdkPayload(
      {
        exchange,
        symbol: 'BTC/USDT',
        market: 'spot',
        side: 'buy',
        type: 'limit',
        price: '10',
        quantity: '2',
        ...(exchange === 'binance' && { clientOrderId: 'example' }),
      },
      { accountId: '123' },
    );
    assert.equal(await sdkTransport(mapped, creds).submit(), '42');
    assert.equal(calls, 1);
  });
}

test('Hyperliquid SDK sends SIEBLY referral and approved builder on a signed limit order', async (t) => {
  const actions = [];
  intercept(t, (_, body) => {
    if (body.type === 'allPerpMetas') return [{ universe: [{ name: 'BTC', szDecimals: 3 }] }];
    if (body.type === 'perpDexs') return [];
    if (body.type === 'spotMeta') return { tokens: [], universe: [] };
    if (body.type === 'userRole') return { role: 'user' };
    if (body.type === 'maxBuilderFee') return 100;
    if (body.action) {
      actions.push(body.action);
      return { status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 42 } }] } } };
    }
    assert.fail('Unexpected SDK request');
  });
  const mapped = mapOrderToSdkPayload({
    exchange: 'hyperliquid',
    symbol: 'BTC/USDC',
    market: 'perp',
    type: 'limit',
    side: 'buy',
    price: '10',
    quantity: '2',
  });
  assert.equal(
    await sdkTransport(mapped, { privateKey: '0x' + randomBytes(32).toString('hex') }).submit(),
    '42',
  );
  // The SDK schedules its referral independently of the order response.
  for (let i = 0; i < 50 && !actions.some((a) => a.type === 'setReferrer'); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(actions.find((a) => a.type === 'setReferrer')?.code, 'SIEBLY');
  assert.deepEqual(actions.find((a) => a.type === 'order')?.builder, {
    b: '0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2',
    f: 100,
  });
});
