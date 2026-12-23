import { parse } from 'lossless-json';

// Several public endpoints send unquoted decimal literals. Preserve their wire
// representation while retaining small integer IDs and status codes for SDK internals.
export const marketTransport = {
  timeout: 10000,
  transformResponse: (body: unknown) =>
    typeof body === 'string' && body.length
      ? parse(body, null, (value) =>
          /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : value,
        )
      : body,
};
