import { D } from '../../orders/rounding.js';
import { candle, type CandleReader, type Candle } from '../model.js';

const spot = {
  '1m': 'ONE_MINUTE',
  '5m': 'FIVE_MINUTE',
  '15m': 'FIFTEEN_MINUTE',
  '1h': 'ONE_HOUR',
  '4h': 'TWO_HOUR',
  '1d': 'ONE_DAY',
} as const;
const global = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '120', '1d': '1D' } as const;

function fourHourBars(rows: Candle[]) {
  const groups = new Map<number, Candle>();
  for (const row of rows.sort((a, b) => a.openTime - b.openTime)) {
    const start = Math.floor(row.openTime / 14400000) * 14400000;
    const prev = groups.get(start);
    if (!prev) groups.set(start, { ...row, openTime: start, closeTime: start + 14400000 - 1 });
    else {
      prev.high = D.max(prev.high, row.high).toFixed();
      prev.low = D.min(prev.low, row.low).toFixed();
      prev.close = row.close;
      prev.volume = new D(prev.volume).plus(row.volume).toFixed();
      prev.quoteVolume = prev.quoteVolume === null || row.quoteVolume === null
        ? null : new D(prev.quoteVolume).plus(row.quoteVolume).toFixed();
    }
  }
  return [...groups.values()];
}
export const coinbase: CandleReader = async (i, w, client) => {
  const start = w.interval === '4h' ? Math.floor(w.start / 14400000) * 14400000 : w.start;
  let rows: Candle[];
  if (i.market === 'spot') {
    const r = await client('coinbaseSpot').getPublicProductCandles({
      product_id: i.exchangeSymbol,
      start: String(Math.floor(start / 1000)),
      end: String(Math.floor(w.end / 1000)),
      granularity: spot[w.interval],
      limit: w.limit * (w.interval === '4h' ? 2 : 1),
    });
    rows = r.candles.map((v) =>
      candle(w.interval, Number(v.start) * 1000, v.open, v.high, v.low, v.close, v.volume),
    );
  } else {
    const perp = client('coinbasePerp');
    const params = {
      instrument_name: i.exchangeSymbol,
      start_timestamp: start,
      end_timestamp: w.end,
      resolution: global[w.interval],
    };
    // The pinned SDK convenience method uses POST. Coinbase Global requires GET.
    const r: Awaited<ReturnType<typeof perp.getTradingviewChartData>> =
      await perp.get('/api/v2/public/get_tradingview_chart_data', params);
    if (r.status === 'no_data') return [];
    if (!r.ticks) throw new Error('Missing Coinbase chart ticks');
    rows = r.ticks.map((t, n) =>
      candle(
        w.interval,
        t,
        r.open?.[n],
        r.high?.[n],
        r.low?.[n],
        r.close?.[n],
        r.volume?.[n],
        r.cost?.[n],
      ),
    );
  }
  return w.interval === '4h' ? fourHourBars(rows) : rows;
};
