import type { AxiosRequestConfig } from 'axios';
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

// Gate's SDK sets its own default headers. Add this one at serialization time
// to retain fractional futures contract counts on public books and trades.
export const gateMarketTransport = {
  ...marketTransport,
  transformRequest(data, headers) {
    headers.set('X-Gate-Size-Decimal', '1');
    return data;
  },
} satisfies AxiosRequestConfig;
