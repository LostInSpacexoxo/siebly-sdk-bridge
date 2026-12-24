import test from 'node:test';
import assert from 'node:assert/strict';
import { contractUnit, recentTrades } from '../dist/streams/trades.js';

// One sell print for each SDK response shape. Derivative contract sizes below
// convert 2 contracts into 0.02 base units.
const p = '3.141592653589793238',
  id = '9007199254740993',
  ts = '1700000000000';
const quantity = '0.02',
  side = 'sell',
  time = '2023-11-14T22:13:20.000Z';
const binance = { getRecentTrades: [{ id, price: p, qty: quantity, time: ts, isBuyerMaker: true }] };
const fills = { data: [{ tradeId: id, price: p, size: quantity, side, ts }] };
const clients = {
  gate: {
    getSpotTrades: [{ id, price: p, amount: quantity, side, create_time_ms: ts }],
    getFuturesContract: { type: 'direct', quanto_multiplier: '0.01' },
    getFuturesTrades: [{ id, price: p, size: '-2', create_time_ms: ts }],
  },
  kucoinSpot: {
    getTradeHistories: { data: [{ sequence: id, price: p, size: quantity, side, time: ts + '000000' }] },
  },
  kucoinPerp: {
    getSymbol: { data: { quoteCurrency: 'USDT', multiplier: '0.01' } },
    getMarketTrades: { data: [{ tradeId: id, price: p, size: '2', side, ts: ts + '000000' }] },
  },
  coinbaseSpot: {
    getPublicMarketTrades: { trades: [{ trade_id: id, side: 'BUY', price: p, size: quantity, time }] },
  },
  coinbasePerp: {
    getLastTradesByInstrument: {
      trades: [{ trade_id: id, direction: side, price: p, amount: quantity, timestamp: ts }],
    },
  },
  hyperliquid: {
    resolveAsset: { canonicalName: 'BTC' },
    getRecentTrades: [{ tid: id, px: p, sz: quantity, side: 'A', time: ts }],
  },
  krakenSpot: {
    getRecentTrades: { result: { last: ts, XXBTZUSD: [[p, quantity, '1700000000', 's', 'l', '', id]] } },
  },
  krakenPerp: {
    getInstruments: { instruments: [{ symbol: 'PF_XBTUSD', tradeable: true, contractSize: '0.01' }] },
    getTradeHistory: { history: [{ uid: id, price: p, size: '2', side, time }] },
  },
  htxSpot: {
    getHistoryTrades: {
      data: [{ data: [{ 'trade-id': id, price: p, amount: quantity, direction: side, ts }] }],
    },
  },
  htxPerp: {
    getLinearSwapContractInfo: { data: [{ contract_code: 'BTC-USDT', contract_size: '0.01' }] },
    getLinearSwapTradeHistory: { data: [{ data: [{ id, price: p, amount: '2', direction: side, ts }] }] },
  },
  binanceSpot: binance,
  binancePerp: binance,
  bybit: {
    getPublicTradingHistory: {
      result: { list: [{ execId: id, price: p, size: quantity, side: 'Sell', time: ts }] },
    },
  },
  bitget: { getSpotRecentTrades: fills, getFuturesRecentTrades: fills },
};
for (const exchange of [
  'gateio',
  'kucoin',
  'coinbase',
  'hyperliquid',
  'kraken',
  'htx',
  'binance',
  'bybit',
  'okx',
  'bitget',
]) {
  test(exchange + ' SDK trade history normalizes spot and linear prints', async () => {
    for (const market of ['spot', 'perp']) {
      const quote = ['coinbase', 'hyperliquid'].includes(exchange)
        ? 'USDC'
        : exchange === 'kraken'
          ? 'USD'
          : 'USDT';
      const pair = { base: 'BTC', quote, market };
      const okx = {
        getInstruments: [{ ctType: 'linear', ctValCcy: 'BTC', ctVal: '0.01' }],
        getTrades: [{ tradeId: id, px: p, sz: market === 'spot' ? quantity : '2', side, ts }],
      };
      const client = (name) =>
        Object.fromEntries(
          Object.entries(name === 'okx' ? okx : clients[name]).map(([method, result]) => [
            method,
            async () => result,
          ]),
        );
      const unit = await contractUnit(client, exchange, pair);
      assert.deepEqual(await recentTrades(client, exchange, pair, unit), [
        { tradeId: id, price: p, quantity, side, timestamp: ts },
      ]);
    }
  });
}
