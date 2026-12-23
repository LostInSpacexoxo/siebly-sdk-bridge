import { once } from 'node:events';
import { parse, rpc, rpcError } from './rpc.js';
import { Fault } from './errors.js';
import type { Dispatch } from './service.js';
import { maxBytes } from './http.js';

export async function stdio(dispatch: Dispatch) {
  let chunks: Buffer[] = [], size = 0;
  async function line() {
    let reply;
    try {
      if (size > maxBytes) throw new Fault(-32600, 'Line exceeds 1 MiB', 400, { kind: 'body_limit' });
      reply = await rpc(dispatch, parse(Buffer.concat(chunks).toString('utf8')));
    } catch (err) { reply = rpcError(err); }
    chunks = [];
    size = 0;
    if (reply !== undefined && !process.stdout.write(JSON.stringify(reply) + '\n')) await once(process.stdout, 'drain');
  }
  // Apply backpressure and bound memory even when a sender never emits a newline.
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      size += end - start;
      if (size <= maxBytes) chunks.push(chunk.subarray(start, end));
      if (newline < 0) break;
      await line();
      start = end + 1;
    }
  }
  if (size) await line();
}
