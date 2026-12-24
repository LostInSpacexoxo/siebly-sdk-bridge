import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { methods, type Method } from './contracts.js';
import type { Config } from './config.js';
import { Fault, fault } from './errors.js';
import { openapi } from './openapi.js';
import { parse, rpc, rpcError } from './rpc.js';
import type { Dispatch } from './service.js';

import { streaming, ssePath, wsPath } from './streams/http.js';
import { maxBytes } from './rpc.js';
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw new Fault(-32600, 'Request exceeds 1 MiB', 413, { kind: 'body_limit' });
    }
    chunks.push(chunk);
  }
  return parse(Buffer.concat(chunks).toString('utf8'));
}
function json(res: ServerResponse, status: number, value?: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(value === undefined ? undefined : JSON.stringify(value));
}
function authorized(header: string | undefined, token: string) {
  const actual = Buffer.from(header ?? ''),
    expected = Buffer.from('Bearer ' + token);
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}
const headers = new Set([
  'host',
  'connection',
  'content-type',
  'content-length',
  'transfer-encoding',
  'accept',
  'accept-encoding',
  'accept-language',
  'user-agent',
  'authorization',
  'cache-control',
  'pragma',
  'origin',
  'sec-fetch-mode',
  'expect',
  'traceparent',
  'tracestate',
]);
export async function listen(cfg: Config, dispatch: Dispatch) {
  const routes = new Map(Object.entries(methods).map(([name, route]) => [route.path, name as Method]));
  const doc = openapi();
  const streams = streaming(cfg);
  const server = createServer({ headersTimeout: 10000, requestTimeout: 30000 }, async (req, res) => {
    try {
      const url = req.url ?? '';
      const path = url.split('?', 1)[0];
      if (
        (url.includes('?') && path !== ssePath) ||
        Object.keys(req.headers).some((key) => !headers.has(key))
      )
        throw new Fault(-32600, 'Unsupported query or header', 400, { kind: 'request_metadata' });
      if (req.headers.authorization && (!cfg.token || !authorized(req.headers.authorization, cfg.token)))
        throw new Fault(-32001, 'Invalid bridge bearer credential', 401, { kind: 'unauthorized' });
      if (req.headers.origin)
        throw new Fault(-32600, 'Browser origins are disabled', 403, { kind: 'origin' });
      const name = routes.get(path);
      if (!name && path !== ssePath && path !== wsPath && path !== '/rpc' && path !== '/openapi.json')
        throw new Fault(-32601, 'Route not found', 404, { kind: 'route' });
      if (
        path !== '/healthz' &&
        path !== '/openapi.json' &&
        cfg.token &&
        !authorized(req.headers.authorization, cfg.token)
      ) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        throw new Fault(-32001, 'Bearer authentication required', 401, { kind: 'unauthorized' });
      }
      const verb = path === '/rpc' ? 'POST' : name ? methods[name].verb.toUpperCase() : 'GET';
      if (req.method !== verb) {
        res.setHeader('Allow', verb);
        throw new Fault(-32600, 'Method not allowed', 405, { kind: 'http_method' });
      }
      if (verb === 'GET') {
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0)
          throw new Fault(-32600, 'Unexpected request body', 400, { kind: 'body' });
        if (path === wsPath) {
          res.setHeader('Upgrade', 'websocket');
          throw new Fault(-32600, 'WebSocket upgrade required', 426, { kind: 'upgrade' });
        }
        if (path === ssePath) return streams.sse(req, res);
        return json(res, 200, name ? await dispatch(name, {}) : doc);
      }
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        throw new Fault(-32600, 'Expected application/json', 415, { kind: 'content_type' });
      if (path === '/rpc') {
        try {
          const result = await rpc(dispatch, await body(req));
          return json(res, result === undefined ? 204 : 200, result);
        } catch (err) {
          if (fault(err).code !== -32700) throw err;
          return json(res, 200, rpcError(err));
        }
      }
      return json(res, 200, await dispatch(name!, await body(req)));
    } catch (err) {
      const f = fault(err);
      json(res, f.status, { error: f.json() });
    }
  });
  streams.attach(
    server,
    (header) => (cfg.token ? authorized(header, cfg.token) : header === undefined),
    headers,
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, resolve);
  });
  const { address, port } = server.address() as AddressInfo;
  process.stderr.write(
    JSON.stringify({
      url: 'http://' + (address.includes(':') ? '[' + address + ']' : address) + ':' + port,
    }) + '\n',
  );
  return () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      streams.close();
    });
}
