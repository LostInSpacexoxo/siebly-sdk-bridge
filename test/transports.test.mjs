import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MainClient } from 'binance';
import { connect } from '../scripts/client.mjs';
import { methods } from '../dist/contracts.js';
import { openapi } from '../dist/openapi.js';

const prefix = ['--import', fileURLToPath(new URL('./fixture.mjs', import.meta.url)), 'dist/cli.js'];
const one = { exchange: 'binance', symbol: 'BTC/USDT', market: 'spot' };
const many = { exchanges: ['binance'], symbol: one.symbol };
const order = { ...one, side: 'buy', price: '10.049', quantity: '2.00001' };
const notice = /SIEBLY.*0\.1%/;

for (const mode of ['http', 'stdio']) {
  test(
    mode + ' session exercises every method, caps and confirmed SDK writes',
    { timeout: 30000 },
    async (t) => {
      const session = await connect(mode, {
        prefix,
        args: ['--live', '--max-open-orders', '1', '--exchanges', 'binance,kraken,hyperliquid'],
        env: { BINANCE_API_KEY: 'fixture', BINANCE_API_SECRET: 'fixture' },
      });
      t.after(() => session.close());
      async function ok(method, params) {
        const { result, error } = await session.call(method, params);
        assert.equal(error, undefined, JSON.stringify(error));
        methods[method].output.parse(result);
        return result;
      }
      async function fails(method, params, code) {
        const { error } = await session.call(method, params);
        assert.equal(error?.code, code, method);
        return error;
      }
      assert.equal((await ok('bridge.health')).mode, 'live');
      assert.equal((await ok('bridge.exchanges')).exchanges.length, 3);
      const quote = (await ok('market.quote', { ...many, market: 'spot' })).results[0].value;
      assert.deepEqual([quote.bid, quote.ask, quote.last], ['99', '101', '100']);
      assert.deepEqual((await ok('market.orderBook', { ...one, depth: 1 })).bids, [['99', '1']]);
      assert.deepEqual(
        (await ok('market.orderBook', { exchange: 'kraken', symbol: 'BTC/USD', market: 'perp', depth: 1 }))
          .bids,
        [['99', '0.02']],
      );
      const bars = (await ok('market.candles', { ...one, interval: '1m', limit: 500 })).candles;
      assert.equal(bars.length, 5);
      assert.deepEqual(
        bars.map((r) => r.openTime),
        bars.map((r) => r.openTime).sort((a, b) => a - b),
      );
      assert.equal(bars[0].open, '100.000000000000000001');
      assert.equal((await ok('market.fundingRate', many)).results[0].value.fundingRate, '0.0001');
      assert.equal(
        (await ok('market.estimateSlippage', { ...many, market: 'spot', side: 'buy', notional: '203' }))
          .bestVenue,
        'binance',
      );
      const rounded = await ok('orders.round', order);
      assert.equal(rounded.rules.tickSize, '0.05');
      assert.equal(rounded.rounded.price, '10');
      assert.equal((await ok('orders.preview', order)).mapped.payload.quantity, '2');
      assert.equal((await ok('orders.place', order)).dryRun, true);
      const over = await fails('orders.place', { ...order, price: '51' }, -32003);
      assert.equal(over.data.risk.notionalUsd, '102');
      assert.equal(over.data.submitted, false);
      assert.equal(
        (await fails('orders.place', { ...order, side: 'sell', price: '0.5', confirmLive: true }, -32003))
          .data.risk.notionalUsd,
        '198',
      );
      const hl = { ...order, exchange: 'hyperliquid', symbol: 'BTC/USDC', market: 'perp' };
      const batch = await ok('preview_orders_batch', {
        orders: [
          { ...order, clientOrderId: 'batch' },
          null,
          { ...order, price: '51' },
          hl,
          { ...order, exchange: 'kucoin' },
          { ...order, confirmLive: true },
        ],
      });
      assert.deepEqual(
        batch.items.map((item) => item.index),
        [0, 1, 2, 3, 4, 5],
      );
      assert.equal(
        batch.items[0].preview.mapped.payload.newClientOrderId,
        new MainClient().getOrderIdPrefix() + 'batch',
      );
      assert.equal(batch.items[1].error.code, -32602);
      assert.equal(batch.items[2].preview.valid, false);
      assert.equal(batch.items[4].error.data.kind, 'disabled');
      assert.equal(batch.items[5].error.code, -32602);
      assert.deepEqual([batch.summary.validCount, batch.summary.invalidCount], [2, 4]);
      assert.match(batch.summary.hyperliquidFeeDisclosure, notice);
      assert.equal(batch.summary.aggregateWithinCap, false);
      const multi = await ok('preview_orders_batch', { orders: Array(6).fill(order) });
      assert.deepEqual(multi.summary, {
        total: 6,
        validCount: 6,
        invalidCount: 0,
        totalNotionalUsd: '120',
        maxNotionalUsd: '100',
        allValid: true,
        allWithinItemCap: true,
        aggregateWithinCap: false,
        hyperliquidFeeDisclosure: null,
      });
      await fails('preview_orders_batch', { orders: [] }, -32602);
      await fails('preview_orders_batch', { orders: Array(21).fill(order) }, -32602);
      for (const method of ['orders.preview', 'orders.place'])
        assert.match((await ok(method, hl)).warnings[0], notice);
      assert.match(
        (await fails('orders.place', { ...hl, confirmLive: true }, -32003)).data.warnings[0],
        notice,
      );
      assert.match(
        (
          await ok('orders.cancel', {
            exchange: hl.exchange,
            market: hl.market,
            symbol: hl.symbol,
            orderId: '42',
          })
        ).warnings[0],
        notice,
      );
      await fails('orders.preview', { ...order, apiKey: 'fixture' }, -32602);
      await fails('orders.round', { ...order, price: 10 }, -32602);
      await fails('account.balances', { exchange: 'kucoin' }, -32001);
      const confirmed = { ...order, confirmLive: true };
      assert.equal((await ok('orders.place', confirmed)).orderId, '42');
      assert.equal((await fails('orders.place', confirmed, -32003)).data.openOrders, 1);
      assert.equal((await ok('account.balances', { exchange: 'binance' })).balances[0].total, '1');
      assert.deepEqual((await ok('account.positions', { exchange: 'binance' })).positions, []);
      const [open] = (await ok('account.openOrders', one)).orders;
      assert.equal(open.exchangeSymbol, 'BTCUSDT');
      const cancellation = { ...one, clientOrderId: open.clientOrderId };
      assert.equal((await ok('orders.cancel', cancellation)).dryRun, true);
      await fails('orders.cancel', { ...cancellation, symbol: 'ETH/USDT', confirmLive: true }, -32000);
      assert.equal((await ok('orders.cancel', { ...cancellation, confirmLive: true })).cancelled, true);
      assert.deepEqual((await ok('account.openOrders', one)).orders, []);
    },
  );

  test(mode + ' default denies confirmed writes and handles protocol errors', async (t) => {
    const s = await connect(mode, { prefix });
    t.after(() => s.close(mode === 'http' ? 'SIGINT' : undefined));
    assert.equal((await s.call('orders.place', { ...order, confirmLive: true })).error.code, -32002);
    assert.match(
      (await s.call('orders.cancel', { ...one, exchange: 'hyperliquid', orderId: '42', confirmLive: true }))
        .error.data.warnings[0],
      notice,
    );
    const raw = async (line) =>
      mode === 'stdio'
        ? s.raw(line)
        : (
            await fetch(s.url + '/rpc', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: line,
            })
          ).json();
    assert.equal((await raw('{')).error.code, -32700);
    assert.equal((await raw('{}')).error.code, -32600);
    const request = { jsonrpc: '2.0', method: 'initialize', id: 'init' };
    assert.equal((await raw(JSON.stringify(request))).result.version, '0.2.0');
    const batch = await raw(
      JSON.stringify([
        { jsonrpc: '2.0', method: 'bridge.health' },
        { ...request, method: 'constructor' },
        request,
      ]),
    );
    assert.equal(batch.length, 2);
    assert.equal(batch[0].error.code, -32601);
    assert.equal(batch[1].id, 'init');
  });
}

test('HTTP bearer authentication, discovery and request boundaries', async (t) => {
  const token = randomBytes(32).toString('hex');
  const s = await connect('http', { prefix, env: { SIEBLY_BRIDGE_TOKEN: token } });
  t.after(() => s.close());
  assert.equal((await s.http('/healthz')).status, 200);
  const doc = await (await s.http('/openapi.json')).json();
  assert.deepEqual(doc, openapi());
  assert.equal(doc.openapi, '3.1.0');
  assert.match(doc.info.description, notice);
  assert.equal(Object.keys(doc.paths).length, 19);
  for (const { path, verb } of Object.values(methods)) {
    const op = doc.paths[path][verb];
    const schema = op.responses['200'].content['application/json'].schema;
    assert.ok(doc.components.schemas[schema.$ref.split('/').pop()]);
    assert.ok(op.responses.default.content['application/json'].schema);
    if (verb === 'post') assert.ok(op.requestBody.required);
  }
  const auth = { authorization: 'Bearer ' + token };
  assert.equal((await s.http('/v1/exchanges')).status, 401);
  assert.equal((await s.http('/rpc', {})).status, 401);
  assert.equal((await s.http('/v1/exchanges', undefined, auth)).status, 200);
  assert.equal((await s.http('/rpc', { jsonrpc: '2.0', method: 'bridge.health' }, auth)).status, 204);
  const batch = await s.http(
    '/rpc',
    { jsonrpc: '2.0', id: 2, method: 'preview_orders_batch', params: { orders: [order] } },
    auth,
  );
  assert.equal((await batch.json()).result.summary.totalNotionalUsd, '20');
  assert.equal((await s.http('/v1/exchanges?apiKey=fixture', undefined, auth)).status, 400);
  assert.equal((await s.http('/v1/exchanges', undefined, { ...auth, 'x-api-key': 'fixture' })).status, 400);
  assert.equal((await s.http('/rpc', { blob: 'x'.repeat(1024 * 1024) }, auth)).status, 413);
});
