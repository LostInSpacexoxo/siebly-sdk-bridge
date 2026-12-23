import { z } from 'zod';
import { methods } from './contracts.js';
import { version } from './config.js';
import { hyperliquidNotice } from './orders/mappers.js';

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
        ...(['orders.preview', 'orders.place', 'orders.cancel'].includes(name) && {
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
