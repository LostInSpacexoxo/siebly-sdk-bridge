import { parse } from 'lossless-json';
import { positive, type Level } from '../walker.js';
import type { BookRequest, VenueBook } from '../market.js';

// Several public endpoints send unquoted decimal literals. Preserve their wire
// representation while retaining small integer IDs and status codes for SDK internals.
export const transport = {
  timeout: 10000,
  transformResponse: (body: string) =>
    parse(body, null, (value) => (/^-?\d{1,15}$/.test(value) ? Number(value) : value)),
};

type RawLevels<T> = { bids: readonly T[]; asks: readonly T[] };
type RawPair = readonly (string | number)[];

export function snapshot<T>(
  request: BookRequest,
  instrument: string,
  book: RawLevels<T>,
  pair: (row: T) => RawPair,
  contractsToBase?: ReturnType<typeof positive>,
): VenueBook {
  function level(row: T): Level {
    const [price, size] = pair(row);
    return [
      String(price),
      contractsToBase ? positive(size, 'contracts').times(contractsToBase) : String(size),
    ];
  }
  return {
    instrument,
    base: request.base,
    quote: request.quote,
    bids: book.bids.map(level),
    asks: book.asks.map(level),
  };
}

export function multiplier(amount: unknown) {
  return positive(amount, 'contract multiplier');
}
