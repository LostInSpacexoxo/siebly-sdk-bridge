import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as sdk from '../dist/orders/clients.js';
import { config } from '../dist/config.js';
import { service } from '../dist/service.js';
import { envNames } from '../dist/trading.js';
import { cases } from './account-cases.mjs';

// Each venue returns one spot and one perp open order. Exercise the full placement
// path with a cap of two; the SDK submit method must never be reached.
const overrides = {
  gateio: [
    [
      sdk.Gate,
      {
        getSpotCurrencyPair: cases.gateio.clients[0].getSpotCurrencyPairs[0],
        getSpotOpenOrders: [{ total: 1 }],
        getFuturesOrders: ({ settle }) => (settle === 'usd1' ? [{}] : []),
      },
    ],
  ],
  kucoin: [
    [
      sdk.KuSpot,
      {
        getSymbol: { data: { priceIncrement: '0.1', baseIncrement: '0.01' } },
        getHFActiveSymbols: { data: { symbols: ['ETH-USDT'] } },
        getHFActiveOrdersPaginated: { data: { totalNum: 1 } },
      },
    ],
    [sdk.KuFutures, { getOrders: { data: { totalNum: 1 } } }],
  ],
  coinbase: [
    [
      sdk.Coinbase,
      {
        getPublicProduct: cases.coinbase.clients[0].getPublicProducts.products[0],
        getOrders: { orders: [{}], has_next: false },
      },
    ],
    [sdk.CoinbaseGlobal, { getOpenOrders: [{}] }],
  ],
  hyperliquid: [
    [
      sdk.Hyperliquid,
      {
        getPerpMetadata: { universe: [{ name: 'ETH', szDecimals: 2 }] },
        getOpenOrders: [{ coin: '@1' }, { coin: 'ETH' }],
      },
    ],
  ],
  kraken: [
    [
      sdk.KrakenSpot,
      {
        getAssetPairs: cases.kraken.clients[0].getAssetPairs,
        getOpenOrders: { result: { open: { example: {} } } },
      },
    ],
    [sdk.KrakenFutures, { getOpenOrders: { openOrders: [{}] } }],
  ],
  htx: [
    [
      sdk.HtxSpot,
      {
        ...Object.fromEntries(
          ['getMarketSymbolsSettings', 'getAccounts', 'getOpenOrders'].map((k) => [
            k,
            cases.htx.clients[0][k],
          ]),
        ),
      },
    ],
    [
      sdk.HtxFutures,
      {
        getLinearSwapIsolatedOpenOrders: { data: { total_size: 0 } },
        getLinearSwapCrossOpenOrders: { data: { total_size: 1 } },
      },
    ],
  ],
  binance: [
    [sdk.BinanceSpot, { getExchangeInfo: cases.binance.clients[0].getExchangeInfo, getOpenOrders: [{}] }],
    [sdk.BinanceFutures, { getAllOpenOrders: [{}] }],
  ],
  bybit: [
    [
      sdk.Bybit,
      {
        getInstrumentsInfo: cases.bybit.clients[0].getInstrumentsInfo,
        getActiveOrders: { result: { list: [{}] } },
      },
    ],
  ],
  okx: [
    [
      sdk.Okx,
      {
        getInstruments: cases.okx.clients[0].getInstruments,
        getOrderList: cases.okx.clients[0].getOrderList,
      },
    ],
  ],
  bitget: [
    [
      sdk.Bitget,
      {
        getSpotSymbolInfo: cases.bitget.clients[0].getSpotSymbolInfo,
        getSpotOpenOrders: { data: [{ orderId: '11' }] },
        getFuturesOpenOrders: ({ productType, status }) => ({
          data: {
            entrustedList: productType === 'USDC-FUTURES' && status === 'partially_filled' ? [{}] : null,
            endId: '22',
          },
        }),
      },
    ],
  ],
};
for (const [exchange, clients] of Object.entries(overrides)) {
  test(exchange + ' denies confirmed placement at combined spot and perp cap', async (t) => {
    const market = exchange === 'hyperliquid' ? 'perp' : 'spot';
    const quote = ['coinbase', 'kraken'].includes(exchange) ? 'USD' : market === 'perp' ? 'USDC' : 'USDT';
    for (const name of envNames(exchange)) {
      const previous = process.env[name];
      process.env[name] = name.endsWith('PRIVATE_KEY')
        ? '0x' + randomBytes(32).toString('hex')
        : name.endsWith('ADDRESS')
          ? '0x' + randomBytes(20).toString('hex')
          : 'fixture';
      t.after(() => {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
      });
    }
    for (const [client, methods] of clients)
      for (const [name, result] of Object.entries(methods))
        t.mock.method(client.prototype, name, async (p) =>
          typeof result === 'function' ? result(p) : result,
        );
    const dispatch = service(config(['--live', '--max-open-orders', '2']));
    const params = { exchange, symbol: 'ETH/' + quote, market, price: '10', quantity: '2', side: 'buy' };
    const { mapped } = await dispatch('orders.preview', params);
    const submit = t.mock.method(clients[0][0].prototype, mapped.method, () =>
      assert.fail('Unexpected submit'),
    );
    await assert.rejects(dispatch('orders.place', { ...params, confirmLive: true }), (err) => {
      assert.equal(err.code, -32003);
      assert.equal(err.data.submitted, false);
      assert.equal(err.data.openOrders, 2, err.message);
      return true;
    });
    assert.equal(submit.mock.callCount(), 0);
  });
}
