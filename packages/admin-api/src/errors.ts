/**
 * HTTP-contract error (requirements:209 §6, task:5828). The admin-API layer
 * maps it to a status code + `{error: code}` JSON body (plus the Retry-After
 * header for 429). Nothing here carries secret material.
 */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** Seconds until the caller may retry (429 only). */
  readonly retryAfterSec: number | undefined;

  constructor(status: number, code: string, opts: { retryAfterSec?: number; message?: string } = {}) {
    super(opts.message ?? code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.retryAfterSec = opts.retryAfterSec;
  }
}

/** Wire shape of an HttpError: status + body + headers (Retry-After on 429). */
export function errorResponse(err: HttpError): {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
} {
  const body: Record<string, unknown> = { error: err.code };
  const headers: Record<string, string> = {};
  if (err.retryAfterSec !== undefined) {
    body.retryAfter = err.retryAfterSec;
    headers['retry-after'] = String(err.retryAfterSec);
  }
  return { status: err.status, body, headers };
}

export const badRequest = (message?: string): HttpError =>
  new HttpError(400, 'bad-request', message === undefined ? {} : { message });
export const unauthorized = (): HttpError => new HttpError(401, 'unauthorized');
export const forbidden = (): HttpError => new HttpError(403, 'forbidden');
export const csrfError = (): HttpError => new HttpError(403, 'csrf');
export const notFound = (): HttpError => new HttpError(404, 'not-found');
export const lastAdmin = (): HttpError => new HttpError(409, 'last-admin');
export const tooManyRequests = (retryAfterSec: number): HttpError =>
  new HttpError(429, 'too-many-requests', { retryAfterSec });
