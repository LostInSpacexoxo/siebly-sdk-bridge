// Process client for smoke tests and public probes. Children inherit no exchange credentials.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { methods } from '../dist/contracts.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
export async function connect(
  mode,
  { command = process.execPath, prefix = [cli], args = [], env = {}, token } = {},
) {
  const child = spawn(
    command,
    [...prefix, '--' + mode, ...(mode === 'http' ? ['--port', '0'] : []), ...args],
    {
      env: { PATH: process.env.PATH, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  const exited = once(child, 'close');
  const stdout = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const stderr = createInterface({ input: child.stderr })[Symbol.asyncIterator]();
  let url,
    id = 0;
  let closed = false;
  async function close(signal) {
    if (!closed) {
      closed = true;
      if (mode === 'stdio' && !signal) child.stdin.end();
      else child.kill(signal ?? 'SIGTERM');
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000).unref();
    try {
      const [code] = await exited;
      if (code !== 0) throw new Error('Bridge exited unsuccessfully');
    } finally {
      clearTimeout(timer);
    }
  }
  if (mode === 'http') {
    const timer = setTimeout(() => child.kill(), 15000).unref();
    try {
      const line = await stderr.next();
      if (line.done) throw new Error('Bridge exited before listening');
      url = JSON.parse(line.value).url;
    } catch (err) {
      child.kill();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  async function raw(line) {
    child.stdin.write(line + '\n');
    const reply = await stdout.next();
    if (reply.done) throw new Error('Bridge closed stdout unexpectedly');
    return JSON.parse(reply.value);
  }
  async function http(path, params, headers = {}) {
    return fetch(new URL(path, url), {
      method: params === undefined ? 'GET' : 'POST',
      headers: {
        ...(params === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token && { authorization: 'Bearer ' + token }),
        ...headers,
      },
      ...(params !== undefined && { body: JSON.stringify(params) }),
      signal: AbortSignal.timeout(120000),
    });
  }
  async function call(method, params = {}) {
    if (mode === 'stdio') {
      const requestId = ++id;
      const r = await raw(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }));
      if (r.id !== requestId || r.jsonrpc !== '2.0') throw new Error('Unexpected RPC response');
      return r;
    }
    const endpoint = methods[method];
    const res = await http(endpoint.path, endpoint.verb === 'post' ? params : undefined);
    const data = await res.json();
    return res.ok ? { result: data } : data;
  }
  return { url, close, raw, http, call };
}
