// Explicit keyless public probe. connect() starts a fresh process with only PATH.
import { Decimal } from 'decimal.js';
import { connect } from './client.mjs';

for (const mode of ['stdio', 'http']) {
  const session = await connect(mode);
  try {
    const { result } = await session.call('bridge.exchanges');
    if (result.mode !== 'dry-run' || result.exchanges.length !== 10)
      throw new Error('Unexpected configuration');
    for (const { exchange } of result.exchanges) {
      const quote =
        exchange === 'hyperliquid' ? 'USDC' : ['coinbase', 'kraken'].includes(exchange) ? 'USD' : 'USDT';
      const symbol = 'BTC/' + quote;
      const one = { exchange, symbol, market: 'spot' },
        many = { exchanges: [exchange], symbol };
      async function probe(method, params) {
        try {
          const { result, error } = await session.call(method, params);
          const failure = error?.message ?? result?.results?.find((row) => row.error)?.error;
          if (failure) throw new Error(failure);
          if (result.valid === false || (method === 'orders.place' && (!result.dryRun || result.submitted)))
            throw new Error('Unexpected order preview');
          console.log(JSON.stringify({ mode, exchange, method, result }));
          return result;
        } catch (err) {
          console.error(JSON.stringify({ mode, exchange, method, error: err.message }));
          process.exitCode = 1;
        }
      }
      const top = await probe('market.quote', { ...many, market: 'spot' });
      const book = await probe('market.orderBook', { ...one, depth: 5 });
      await probe('market.candles', { ...one, interval: '1m', limit: 3 });
      await probe('market.fundingRate', many);
      await probe('market.estimateSlippage', { ...many, market: 'spot', side: 'buy', notional: '50' });
      const price = book?.asks[0]?.[0] ?? top?.results[0]?.value?.ask ?? '100000';
      const order = { ...one, side: 'buy', price, quantity: new Decimal(50).div(price).toFixed(12) };
      for (const method of ['orders.round', 'orders.preview', 'orders.place']) await probe(method, order);
    }
  } finally {
    await session.close();
  }
}
