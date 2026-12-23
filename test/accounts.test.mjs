import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdapters } from '../dist/accounts/adapters.js';
import { cases } from './account-cases.mjs';

for (const [exchange, fixture] of Object.entries(cases)) {
  test(exchange + ' normalizes account data and cancels individual spot and perp IDs', async () => {
    const calls = [];
    const clients = fixture.clients.map((methods) =>
      Object.fromEntries(
        Object.entries(methods).map(([name, value]) => [
          name,
          async (params) => {
            calls.push(name);
            return typeof value === 'function' ? value(params) : structuredClone(value);
          },
        ]),
      ),
    );
    const [adapter] = createAdapters({ exchanges: [exchange], clients: { [exchange]: clients }, env: {} });
    const instruments = await adapter.markets();
    const snapshot = await adapter.account(instruments);
    assert.equal(snapshot.balances.find((b) => b.asset === 'ETH').usdValue, '100');
    assert.equal(snapshot.positions[0].baseSize, fixture.baseSize);
    assert.deepEqual(
      snapshot.orders.map((o) => [o.market, o.orderId, o.remaining]),
      [
        ['spot', '11', '2'],
        ['perp', '22', '2'],
      ],
    );
    for (const order of snapshot.orders) {
      const instrument = instruments.find((i) => i.symbol === order.symbol && i.market === order.market);
      assert.equal(await adapter.cancel({ ...order, assetId: instrument?.assetId }), order.orderId);
    }
    assert.deepEqual(
      calls.filter((n) => fixture.cancel.includes(n)),
      fixture.cancel,
    );
  });
}
