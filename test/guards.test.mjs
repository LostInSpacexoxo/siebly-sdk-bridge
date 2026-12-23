import test from 'node:test';
import assert from 'node:assert/strict';
import { MainClient, USDMClient } from 'binance';
import { config } from '../dist/config.js';
import { sdkTransport } from '../dist/orders/transport.js';
import { mapOrderToSdkPayload } from '../dist/orders/mappers.js';

test('reject invalid CLI limits and inconsistent transports', () => {
  for (const args of [
    ['--max-notional-usd', 'NaN'],
    ['--max-notional-usd', '0'],
    ['--max-open-orders', '1.5'],
    ['--max-open-orders', '0'],
    ['--port', '0'],
    ['--stdio', '--http'],
    ['--exchanges', 'typo'],
    ['--http', '--port', '65536'],
  ])
    assert.throws(() => config(args));
  assert.equal(config(['--http', '--port', '0']).port, 0);
  assert.deepEqual(config(['--exchanges', 'okx,kucoin,okx']).enabled, ['okx', 'kucoin']);
});

test('spot placement counts open futures and conditional orders across symbols', async (t) => {
  t.mock.method(MainClient.prototype, 'getOpenOrders', async () => []);
  t.mock.method(USDMClient.prototype, 'getAllOpenOrders', async () => [{ symbol: 'ETHUSDT' }]);
  t.mock.method(USDMClient.prototype, 'getOpenAlgoOrders', async () => [{ symbol: 'SOLUSDT' }]);
  const mapped = mapOrderToSdkPayload({
    exchange: 'binance',
    symbol: 'BTC/USDT',
    market: 'spot',
    side: 'buy',
    type: 'limit',
    quantity: '1',
    price: '10',
  });
  const session = sdkTransport(mapped, {});
  assert.equal(await session.countOpenOrders(10), 2);
  t.mock.method(USDMClient.prototype, 'getOpenAlgoOrders', async () => null);
  await assert.rejects(session.countOpenOrders(10));
});
