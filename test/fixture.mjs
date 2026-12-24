// Test-process preload only. The installed CLI has no fixture switch.
import './offline.mjs';
import { MainClient, USDMClient, WebsocketClient } from 'binance';
import { RestClient as Hyperliquid } from '@siebly/hyperliquid-api';
import { DerivativesClient } from '@siebly/kraken-api';

const symbol = 'BTCUSDT';
const instrument = {
  symbol,
  baseAsset: 'BTC',
  quoteAsset: 'USDT',
  status: 'TRADING',
  filters: [
    { filterType: 'PRICE_FILTER', tickSize: '0.05' },
    { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
    { filterType: 'NOTIONAL', minNotional: '1' },
  ],
};
const orders = [];
Object.assign(MainClient.prototype, {
  async getExchangeInfo() {
    return { symbols: [instrument] };
  },
  async getSymbolOrderBookTicker() {
    return [{ symbol, bidPrice: '99', askPrice: '101' }];
  },
  async get24hrChangeStatistics() {
    return { lastPrice: '100' };
  },
  async getOrderBook() {
    return {
      bids: [
        ['98', '2'],
        ['99', '1'],
      ],
      asks: [
        ['102', '3'],
        ['101', '1'],
      ],
    };
  },
  async getAccountInformation() {
    return { balances: [{ asset: 'BTC', free: '1', locked: '0' }] };
  },
  async getOpenOrders() {
    return structuredClone(orders);
  },
  async submitNewOrder(p) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    const orderId = 42 + orders.length;
    orders.push({ ...p, orderId, clientOrderId: p.newClientOrderId, origQty: p.quantity, executedQty: '0' });
    return { orderId };
  },
  async cancelOrder({ orderId }) {
    const index = orders.findIndex((o) => o.orderId === orderId);
    if (index < 0) throw new Error('Unknown fixture order');
    orders.splice(index, 1);
    return { orderId };
  },
});
Object.assign(USDMClient.prototype, {
  async getExchangeInfo() {
    return { symbols: [] };
  },
  async getMarkPrice(p) {
    return p
      ? { markPrice: '100', indexPrice: '99.9', lastFundingRate: '0.0001', nextFundingTime: 1700000000000 }
      : [];
  },
  async getBalanceV3() {
    return [];
  },
  async getFuturesSymbolConfig() {
    return [];
  },
  async getOpenAlgoOrders() {
    return [];
  },
  async getPositionsV3() {
    return [];
  },
  async getAllOpenOrders() {
    return [];
  },
});
Hyperliquid.prototype.getPerpMetadata = async () => ({ universe: [{ name: 'BTC', szDecimals: 3 }] });
DerivativesClient.prototype.getInstruments = async () => ({
  instruments: [{ symbol: 'PF_XBTUSD', tradeable: true, contractSize: '0.01' }],
});
DerivativesClient.prototype.getOrderbook = async () => ({
  orderBook: {
    bids: [
      ['98', '1'],
      ['99', '2'],
    ],
    asks: [['101', '3']],
  },
});
MainClient.prototype.getKlines = async ({ startTime }) => [
  [startTime, '100.000000000000000001', '103', '99', '101', '1.000000000000000001', 0, '101.5'],
];

MainClient.prototype.getRecentTrades = async () => [
  {
    id: '9007199254740993',
    price: '99',
    qty: '0.1234567890123456789',
    isBuyerMaker: true,
    time: 1700000000000,
  },
];

WebsocketClient.prototype.subscribeSpotTrades = async function (symbol) {
  this.emit('message', {
    e: 'trade',
    s: symbol,
    t: '9007199254740993',
    p: '99',
    q: '0.1234567890123456789',
    T: 1700000000000,
    m: true,
  });
};
