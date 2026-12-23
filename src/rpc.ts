import { Fault, fault } from './errors.js';
import type { Dispatch } from './service.js';

export const maxBytes = 1024 * 1024;
const invalidRequest = () => new Fault(-32600, 'Invalid Request', 400, { kind: 'invalid_request' });
export function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Fault(-32700, 'Parse error', 400, { kind: 'invalid_json' });
  }
}
export function rpcError(err: unknown, id: unknown = null) {
  return { jsonrpc: '2.0', id, error: fault(err).json() };
}
async function request(dispatch: Dispatch, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return rpcError(invalidRequest());
  const r = value as Record<string, unknown>;
  if (
    r.jsonrpc !== '2.0' ||
    typeof r.method !== 'string' ||
    (Object.hasOwn(r, 'id') && r.id !== null && typeof r.id !== 'string' && !Number.isSafeInteger(r.id)) ||
    Object.keys(r).some((k) => !['jsonrpc', 'id', 'method', 'params'].includes(k))
  )
    return rpcError(invalidRequest());
  const notification = !Object.hasOwn(r, 'id');
  try {
    const result = await dispatch(
      r.method === 'initialize' ? 'bridge.health' : r.method,
      r.params === undefined ? {} : r.params,
    );
    return notification ? undefined : { jsonrpc: '2.0', id: r.id, result };
  } catch (err) {
    return notification ? undefined : rpcError(err, r.id);
  }
}
export async function rpc(dispatch: Dispatch, value: unknown) {
  if (!Array.isArray(value)) return request(dispatch, value);
  if (!value.length) return rpcError(invalidRequest());
  const responses = [];
  for (const item of value) {
    const reply = await request(dispatch, item);
    if (reply) responses.push(reply);
  }
  return responses.length ? responses : undefined;
}
