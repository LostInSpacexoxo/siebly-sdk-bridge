import type { RestClient } from 'okx-api';
import { dec } from '../model.js';
import { Book, id, instrument, mid, pages, signed, sub, type Driver } from './common.js';
function receipt(rows: { sCode: string; ordId: string }[]) {
  if (rows[0]?.sCode !== '0') throw new Error('OKX request rejected');
  return id(rows[0].ordId);
}
export function okx(client: RestClient): Driver {
  return {
    async markets() {
      const [s, p, t, m] = await Promise.all([
        client.getInstruments({ instType: 'SPOT' }),
        client.getInstruments({ instType: 'SWAP' }),
        client.getTickers({ instType: 'SPOT' }),
        client.getMarkPrice({ instType: 'SWAP' }),
      ]);
      const mids = new Map(t.map((x) => [x.instId, mid(x.bidPx, x.askPx)]));
      const marks = new Map((m as { instId: string; markPx: string }[]).map((x) => [x.instId, x.markPx]));
      return [
        ...s
          .filter((i) => i.state === 'live')
          .flatMap((i) =>
            instrument({
              exchange: 'okx',
              market: 'spot',
              symbol: i.instId,
              base: i.baseCcy,
              quote: i.quoteCcy,
              price: mids.get(i.instId),
              tick: i.tickSz,
              step: i.lotSz,
              multiplier: 1,
              minSize: i.minSz,
            }),
          ),
        ...p
          .filter((i) => i.state === 'live' && i.ctType === 'linear' && i.settleCcy === 'USDT')
          .flatMap((i) =>
            instrument({
              exchange: 'okx',
              market: 'perp',
              symbol: i.instId,
              base: i.ctValCcy,
              quote: i.settleCcy,
              price: marks.get(i.instId),
              tick: i.tickSz,
              step: i.lotSz,
              multiplier: dec(i.ctVal)
                .times(i.ctMult || 1)
                .toFixed(),
              minSize: i.minSz,
            }),
          ),
      ];
    },
    async account(markets) {
      const account = new Book('okx', markets);
      const [wallet, positions] = await Promise.all([
        client.getBalance(),
        client.getPositions({ instType: 'SWAP' }),
      ]);
      wallet
        .flatMap((x) => x.details)
        .forEach((x) => account.balance(x.ccy, x.availBal || 0, sub(x.cashBal, x.availBal || 0)));
      positions
        .filter((x) => x.instId.endsWith('-USDT-SWAP'))
        .forEach((x) =>
          account.position({
            symbol: x.instId,
            signedSize: x.posSide === 'net' ? x.pos : signed(x.pos, x.posSide),
            entry: x.avgPx,
            pnl: x.upl,
            leverage: x.lever,
            liquidation: x.liqPx,
            mode: x.mgnMode + '/' + x.posSide,
          }),
        );
      for (const instType of ['SPOT', 'SWAP'] as const) {
        const orders = await pages(async (after) => {
          const rows = await client.getOrderList({ instType, after, limit: '100' });
          return { rows, next: rows.length === 100 ? rows.at(-1)?.ordId : undefined };
        });
        orders
          .filter((x) => instType === 'SPOT' || x.instId.endsWith('-USDT-SWAP'))
          .forEach((x) =>
            account.order({
              market: instType === 'SPOT' ? 'spot' : 'perp',
              symbol: x.instId,
              orderId: x.ordId,
              clientId: x.clOrdId,
              direction: x.side,
              type: x.ordType,
              price: x.px,
              quantity: x.sz,
              filled: x.accFillSz,
              reduceOnly: String(x.reduceOnly) === 'true',
              time: x.cTime,
            }),
          );
      }
      return account;
    },
    async cancel(o) {
      return receipt(await client.cancelOrder({ instId: o.symbol, ordId: o.orderId }));
    },
  };
}
