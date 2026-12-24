import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { Config } from '../config.js';
import { Fault, fault, invalid } from '../errors.js';
import { MarketSession, subscription } from './market.js';

export const ssePath = '/v1/stream/market';
export const wsPath = '/v1/ws/market';
const bufferLimit = 1024 * 1024;

function query(url: string) {
  const values: Record<string, unknown> = Object.create(null);
  for (const [k, v] of new URLSearchParams(url.slice(ssePath.length))) {
    if (Object.hasOwn(values, k)) throw invalid();
    if (k === 'depth' || k === 'intervalMs') {
      if (!/^\d+$/.test(v)) throw invalid();
      values[k] = Number(v);
    } else {
      values[k] = k === 'channels' ? v.split(',') : v;
    }
  }
  return values;
}

export function streaming(cfg: Config) {
  const clients = new Set<() => void>();
  let closing = false;

  function sse(req: IncomingMessage, res: ServerResponse) {
    if (closing) throw new Fault(-32000, 'Bridge shutting down', 503, { kind: 'shutdown' });
    const r = subscription(query(req.url!), cfg);
    function write(text: string) {
      if (res.destroyed || res.writableEnded) return;
      if (res.writableLength + Buffer.byteLength(text) > bufferLimit) return res.destroy();
      res.write(text);
    }
    const session = new MarketSession((type, payload) => {
      write('event: ' + type + '\ndata: ' + JSON.stringify(payload) + '\n\n');
    });
    const timer = setInterval(() => write(': keepalive\n\n'), 15000);
    function cleanup() {
      clients.delete(stop);
      clearInterval(timer);
      session.close();
    }
    function stop() {
      cleanup();
      if (res.writableNeedDrain) res.destroy();
      else res.end();
    }
    clients.add(stop);
    res.once('close', cleanup);
    res.once('error', () => {
      cleanup();
      res.destroy();
    });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    write('event: ready\ndata: ' + JSON.stringify(r) + '\n\n');
    session.update(r, true);
  }

  const options = { noServer: true, clientTracking: false, maxPayload: 16 * 1024, closeTimeout: 1000 };
  const wss = new WebSocketServer(options);
  function connected(ws: WebSocket) {
    function send(type: string, payload: Record<string, unknown>) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > bufferLimit) return ws.terminate();
      ws.send(JSON.stringify({ type, ...payload }));
    }
    const session = new MarketSession(send);
    function cleanup() {
      clients.delete(stop);
      session.close();
    }
    function stop() {
      cleanup();
      ws.close(1001, 'Bridge shutting down');
    }
    clients.add(stop);
    ws.once('close', cleanup);
    ws.on('error', () => {
      cleanup();
      ws.terminate();
    });
    ws.on('message', (raw, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        if (binary) throw invalid();
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          throw invalid();
        }
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw invalid();
        const { op, ...params } = message;
        if (op === 'ping' && !Object.keys(params).length) return send('pong', { ts: Date.now() });
        if (op !== 'subscribe' && op !== 'unsubscribe') throw invalid();
        const r = subscription(params, cfg);
        session.update(r, op === 'subscribe');
        send(op === 'subscribe' ? 'subscribed' : 'unsubscribed', r);
      } catch (error) {
        send('error', { error: fault(error).json() });
      }
    });
  }

  function attach(server: Server, allowed: (header?: string) => boolean, headers: Set<string>) {
    const upgradeHeaders = new Set([
      ...headers,
      'upgrade',
      'sec-websocket-key',
      'sec-websocket-version',
      'sec-websocket-extensions',
      'sec-websocket-protocol',
    ]);
    server.on('upgrade', (req, socket, head) => {
      const reject = (status: string) => {
        socket.once('error', () => socket.destroy());
        socket.end(
          'HTTP/1.1 ' +
            status +
            '\r\nConnection: close\r\n' +
            (status.startsWith('401') ? 'WWW-Authenticate: Bearer\r\n' : '') +
            'Content-Length: 0\r\n\r\n',
          () => socket.destroy(),
        );
      };
      if (closing) return reject('503 Service Unavailable');
      if (req.url !== wsPath) return reject('404 Not Found');
      if (!allowed(req.headers.authorization)) return reject('401 Unauthorized');
      if (req.headers.origin) return reject('403 Forbidden');
      if (
        Object.keys(req.headers).some((key) => !upgradeHeaders.has(key)) ||
        req.headers['transfer-encoding'] ||
        Number(req.headers['content-length'] ?? 0) !== 0
      )
        return reject('400 Bad Request');
      wss.handleUpgrade(req, socket, head, connected);
    });
  }
  return {
    sse,
    attach,
    close() {
      closing = true;
      for (const close of clients) close();
      wss.close();
    },
  };
}
