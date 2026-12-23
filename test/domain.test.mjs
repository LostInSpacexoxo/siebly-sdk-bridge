import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCanonicalSymbol, toExchangeSymbol } from '../dist/orders/symbols.js';
import { roundPrice, roundQuantity } from '../dist/orders/rounding.js';
import { estimateSlippage } from '../dist/books/walker.js';

test('canonical pairs retain their settlement and map wrapped Hyperliquid spot assets', () => {
  const spot = parseCanonicalSymbol('xbt/usdc');
  assert.equal(toExchangeSymbol('hyperliquid', spot), 'UBTC/USDC');
  assert.equal(toExchangeSymbol('kucoin', { ...spot, quote: 'USDT', market: 'perp' }), 'XBTUSDTM');
  assert.throws(() => parseCanonicalSymbol('BTC/USD:USDT'));
});

test('round to the safe side on non-power-of-ten ticks and floor size', () => {
  const rules = { exchange: 'bybit', tickSize: 0.05, stepSize: 0.003 };
  assert.equal(roundPrice('10.049', rules, 'buy'), '10');
  assert.equal(roundPrice('10.049', rules, 'sell'), '10.05');
  assert.equal(roundQuantity('0.00999', rules), '0.009');
  assert.throws(() => roundQuantity('0.002', rules));
});

test('slippage walks best prices first and distinguishes partial fills', () => {
  const book = {
    bids: [
      ['95', '1'],
      ['99', '1'],
    ],
    asks: [
      ['103', '1'],
      ['101', '1'],
    ],
  };
  const full = estimateSlippage(book, { side: 'buy', quoteQty: '204' });
  assert.equal(full.vwap, '102');
  assert.equal(full.worstPrice, '103');
  assert.equal(full.slippageVsMidBps, '200');
  const partial = estimateSlippage(book, { side: 'sell', baseQty: '3' });
  assert.equal(partial.fullyFilled, false);
  assert.equal(partial.unfilledBase, '1');
});

test('Coinbase price tiers respect venue increments', () => {
  const rules = { exchange: 'coinbase', tickSize: 0.1, tickBands: [{ above: 100, tick: 0.5 }] };
  assert.equal(roundPrice('100.49', rules, 'buy'), '100');
  assert.equal(roundPrice('100.49', rules, 'sell'), '100.5');
});
