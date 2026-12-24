import { z } from 'zod';
import { methods, streamInput } from './contracts.js';
import { hyperliquidNotice, version } from './config.js';

type Schema = Record<string, unknown>;
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });
const content = (schema: Schema) => ({ 'application/json': { schema } });
const response = (description: string, schema: Schema) => ({ description, content: content(schema) });
const identifier = { type: ['string', 'integer', 'null'] };
function schema(type: z.ZodType, io: 'input' | 'output') {
  const { $schema, ...result } = z.toJSONSchema(type, { io, target: 'draft-2020-12' });
  return result;
}
export function openapi() {
  const schemas: Record<string, Schema> = {
    Error: {
      type: 'object',
      required: ['code', 'message', 'data'],
      properties: {
        code: { type: 'integer' },
        message: { type: 'string' },
        data: {
          type: 'object',
          required: ['kind'],
          properties: { kind: { type: 'string' }, warnings: { type: 'array', items: { type: 'string' } } },
          additionalProperties: true,
        },
      },
    },
    ErrorResponse: { type: 'object', required: ['error'], properties: { error: ref('Error') } },
    OpenApiDocument: {
      type: 'object',
      required: ['openapi', 'info', 'paths', 'components'],
      properties: {
        openapi: { const: '3.1.0' },
        info: { type: 'object' },
        paths: { type: 'object' },
        components: { type: 'object' },
      },
    },
  };
  const errorResponse = response('Structured error', ref('ErrorResponse'));
  const protectedEndpoint = [{ bearerAuth: [] }, {}];
  const paths: Record<string, unknown> = {};
  const rpcRequests: Schema[] = [],
    results: Schema[] = [];
  for (const [name, endpoint] of Object.entries(methods)) {
    const title = name
      .split('.')
      .map((s) => s[0].toUpperCase() + s.slice(1))
      .join('');
    const input = title + 'Params',
      output = title + 'Result';
    schemas[input] = schema(endpoint.input, 'input');
    schemas[output] = schema(endpoint.output, 'output');
    const post = endpoint.verb === 'post';
    paths[endpoint.path] = {
      [endpoint.verb]: {
        operationId: title[0].toLowerCase() + title.slice(1),
        summary: endpoint.summary,
        ...(['orders.preview', 'preview_orders_batch', 'orders.place', 'orders.cancel'].includes(name) && {
          description: hyperliquidNotice,
        }),
        security: endpoint.path === '/healthz' ? [] : protectedEndpoint,
        ...(post && { requestBody: { required: true, content: content(ref(input)) } }),
        responses: { '200': response('Success', ref(output)), default: errorResponse },
      },
    };
    results.push(ref(output));
    rpcRequests.push({
      type: 'object',
      additionalProperties: false,
      required: post ? ['jsonrpc', 'method', 'params'] : ['jsonrpc', 'method'],
      properties: {
        jsonrpc: { const: '2.0' },
        id: identifier,
        method: name === 'bridge.health' ? { enum: [name, 'initialize'] } : { const: name },
        params: ref(input),
      },
    });
  }
  const stream = schema(streamInput, 'input').properties!;
  const channels = {
    type: 'string',
    pattern: '^(bbo|orderbook|trades)(,(bbo|orderbook|trades))*$',
    default: 'bbo',
  };
  const decimal = { type: 'string', description: 'Exact decimal string' };
  const levels = { type: 'array', items: { type: 'array', items: decimal, minItems: 2, maxItems: 2 } };
  const object = (properties: Schema) => ({ type: 'object', properties, required: Object.keys(properties) });
  function event(channel: string, data: Schema) {
    return object({
      channel: { const: channel },
      exchange: stream.exchange,
      symbol: stream.symbol,
      market: stream.market,
      source: { enum: ['ws', 'poll'] },
      ts: { type: 'integer', description: 'Bridge time in Unix milliseconds' },
      data: object(data),
    });
  }
  schemas.MarketEvent = {
    oneOf: [
      event('bbo', {
        bidPrice: decimal,
        bidSize: decimal,
        askPrice: decimal,
        askSize: decimal,
        midPrice: decimal,
        spreadBps: decimal,
      }),
      event('orderbook', { depth: stream.depth, bids: levels, asks: levels }),
      event('trades', {
        tradeId: { type: 'string' },
        price: decimal,
        quantity: decimal,
        side: { enum: ['buy', 'sell'] },
        timestamp: decimal,
      }),
    ],
  };
  paths['/v1/stream/market'] = {
    get: {
      operationId: 'streamMarket',
      summary: 'Stream public market data as Server-Sent Events',
      description:
        'Opens with ready, then emits market events (MarketEvent JSON), recoverable error events and keepalive comments. The WebSocket transport uses GET /v1/ws/market with HTTP Upgrade.',
      security: protectedEndpoint,
      parameters: Object.entries({ ...stream, channels }).map(([name, value]) => ({
        name,
        in: 'query',
        required: name === 'exchange' || name === 'symbol',
        schema: value,
      })),
      responses: {
        '200': {
          description: 'UTF-8 SSE stream. Each market event contains one normalized market payload.',
          content: {
            'text/event-stream': { schema: { type: 'string' }, 'x-market-event-schema': ref('MarketEvent') },
          },
        },
        default: errorResponse,
      },
    },
  };
  paths['/v1/ws/market'] = {
    get: {
      operationId: 'upgradeMarketWebSocket',
      summary: 'Upgrade to an RFC 6455 market WebSocket',
      description:
        'Send JSON subscribe, unsubscribe or ping frames. Replies are subscribed, unsubscribed, pong, market or error frames. A socket can subscribe to 20 instrument/channel combinations.',
      security: protectedEndpoint,
      responses: {
        '101': { description: 'Switching Protocols' },
        '426': errorResponse,
        default: errorResponse,
      },
    },
  };
  schemas.RpcRequest = { oneOf: rpcRequests };
  const rpcBase = { jsonrpc: { const: '2.0' }, id: identifier };
  schemas.RpcResponse = {
    oneOf: [
      {
        type: 'object',
        required: ['jsonrpc', 'id', 'result'],
        properties: { ...rpcBase, result: { anyOf: results } },
      },
      {
        type: 'object',
        required: ['jsonrpc', 'id', 'error'],
        properties: { ...rpcBase, error: ref('Error') },
      },
    ],
  };
  const singleOrBatch = (name: string) => ({
    oneOf: [ref(name), { type: 'array', minItems: 1, items: ref(name) }],
  });
  paths['/rpc'] = {
    post: {
      operationId: 'rpc',
      summary: 'JSON-RPC 2.0 request or batch',
      security: protectedEndpoint,
      requestBody: { required: true, content: content(singleOrBatch('RpcRequest')) },
      responses: {
        '200': response('RPC response', singleOrBatch('RpcResponse')),
        '204': { description: 'Notification accepted' },
        default: errorResponse,
      },
    },
  };
  paths['/openapi.json'] = {
    get: {
      operationId: 'getOpenApi',
      security: [],
      summary: 'Export this API contract',
      responses: { '200': response('OpenAPI 3.1 document', ref('OpenApiDocument')), default: errorResponse },
    },
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'Siebly SDK Bridge',
      version,
      license: { name: 'MIT', identifier: 'MIT' },
      description:
        hyperliquidNotice +
        ' Local exchange SDK sidecar. Live writes require --live and confirmLive. When bearer authentication is configured, /rpc and /v1/* require it.',
    },
    paths,
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } }, schemas },
  };
}
