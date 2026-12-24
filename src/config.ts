import { parseArgs } from 'node:util';
import { exchanges, type ExchangeId } from './orders/types.js';
import { checkExchange } from './orders/symbols.js';
import { positive } from './orders/rounding.js';

const traceFlags = [
  'NODE_DEBUG',
  'GATETRACE',
  'KUCOINTRACE',
  'CBTRACE',
  'KRAKENTRACE',
  'HTXTRACE',
  'BYBITTRACE',
  'BITGETTRACE',
];
export const tracing = () => traceFlags.some((name) => Boolean(process.env[name]));

export const hyperliquidNotice =
  'Hyperliquid SDK referral code SIEBLY: live writes may set this referral and trigger main-wallet approval of a 0.1% builder fee.';

export const version = '0.2.0';
export const help = `siebly-sdk-bridge ${version}

Usage: siebly-sdk-bridge [--stdio | --http] [options]

  --stdio                  JSON-RPC 2.0 over NDJSON (default)
  --http                   REST, SSE, WebSocket, /rpc, /openapi.json and /healthz
  openapi                  Print the OpenAPI 3.1 document and exit
  --auth-token TOKEN       Require bearer auth on /v1/* and /rpc (or SIEBLY_BRIDGE_TOKEN)
  --host HOST              HTTP bind address (default 127.0.0.1)
  --port N                 HTTP port (default 8765, 0 selects a free port)
  --live                   Permit individually confirmed SDK writes
  --max-notional-usd N     Maximum rounded order notional (default 100)
  --max-open-orders N      Maximum open orders across supported markets at the venue (default 10)
  --exchanges CSV          Comma-separated exchange IDs
  --help                   Show this help
  --version                Print version`;

export function config(args: string[]) {
  const { values: v } = parseArgs({
    args,
    options: {
      stdio: { type: 'boolean' },
      http: { type: 'boolean' },
      live: { type: 'boolean' },
      'auth-token': { type: 'string' },
      host: { type: 'string' },
      port: { type: 'string' },
      exchanges: { type: 'string' },
      'max-open-orders': { type: 'string' },
      'max-notional-usd': { type: 'string' },
      version: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if ((v.stdio && v.http) || (!v.http && (v.host !== undefined || v.port !== undefined)))
    throw new Error('Select one transport and use host/port only with --http.');
  if (v['auth-token'] !== undefined && (!v.http || !v['auth-token'].trim()))
    throw new Error('Expected a nonempty HTTP bearer token.');
  function integer(raw: string, min: number, max: number) {
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max)
      throw new Error('Invalid integer option.');
    return n;
  }
  const enabled: ExchangeId[] = [];
  for (const id of v.exchanges === undefined ? exchanges : v.exchanges.split(',').map((s) => s.trim())) {
    checkExchange(id);
    if (!enabled.includes(id)) enabled.push(id);
  }
  return {
    enabled,
    version: v.version,
    help: v.help,
    http: !!v.http,
    token: v['auth-token'] ?? process.env.SIEBLY_BRIDGE_TOKEN,
    host: v.host ?? '127.0.0.1',
    port: integer(v.port ?? '8765', 0, 65535),
    live: !!v.live,
    maxOpenOrders: integer(v['max-open-orders'] ?? '10', 1, Number.MAX_SAFE_INTEGER),
    maxNotionalUsd: positive(v['max-notional-usd'] ?? '100', 'max-notional-usd').toFixed(),
  };
}
export type Config = ReturnType<typeof config>;
