// Verification child only. Fail closed even if an SDK changes its routing.
const net = require('node:net');
const { syncBuiltinESMExports } = require('node:module');
const allowed = new Set(['testnet.binance.vision', 'stream.testnet.binance.vision']);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' && options !== null ? options.host : args[1];
  if (!allowed.has(host)) throw new Error('Public Spot Testnet connections only');
  return connect.apply(this, args);
};
syncBuiltinESMExports();

// Preserve the pinned SDK's transport, response parsing and broker mapping.
const routing = require('binance/lib/util/requestUtils');
const resolveUrl = routing.getRestBaseUrl;
routing.getRestBaseUrl = (market) => {
  if (market !== 'spot1') throw new Error('Spot Testnet only');
  return resolveUrl('spottest', {});
};
const { WebsocketClient } = require('binance');
const subscribe = WebsocketClient.prototype.subscribeSpotTrades;
WebsocketClient.prototype.subscribeSpotTrades = function (symbol) {
  return subscribe.call(this, symbol, 'mainTestnetPublic');
};
