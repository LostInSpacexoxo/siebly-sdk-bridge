export class Fault extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly status: number,
    readonly data: Record<string, unknown>,
  ) {
    super(message);
  }
  json() {
    return { code: this.code, message: this.message, data: this.data };
  }
}
export const invalid = () => new Fault(-32602, 'Invalid params', 400, { kind: 'invalid_params' });
export function fault(error: unknown) {
  return error instanceof Fault ? error : new Fault(-32603, 'Internal error', 500, { kind: 'internal' });
}
