/**
 * Turns low-level request failures into errors a user can act on.
 *
 * Browsers report an unreachable server as a bare "Failed to fetch" TypeError,
 * which tells an operator nothing. Every API error is classified here so pages,
 * toasts and the connection banner can all speak the same language.
 */

export type ApiErrorKind =
  | 'offline' // no response at all: backend stopped, wrong URL, network down
  | 'timeout' // the server accepted the request but did not answer in time
  | 'unauthorized' // 401: the session expired or the token was rejected
  | 'forbidden' // 403: signed in, but this role may not do that
  | 'not_found' // 404
  | 'server' // 5xx: the backend failed while handling the request
  | 'client' // other 4xx, usually a validation message worth showing as is
  | 'unknown';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(message: string, kind: ApiErrorKind, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
}

export const ERROR_MESSAGES: Record<ApiErrorKind, string> = {
  offline: "Can't reach the VisionGuard server. Check that the backend is running.",
  timeout: 'The VisionGuard server took too long to respond. Please try again.',
  unauthorized: 'Your session has expired. Please sign in again.',
  forbidden: "You don't have permission to do that.",
  not_found: "The requested item doesn't exist or was removed.",
  server: 'The VisionGuard server ran into a problem. Please try again in a moment.',
  client: 'The request could not be completed.',
  unknown: 'Something went wrong. Please try again.',
};

/** Backend messages that only restate the status code add nothing for a user. */
const isGeneric = (message?: string) => !message || /^HTTP Error: \d+$/.test(message);

export function classifyHttpError(status: number, backendMessage?: string): { kind: ApiErrorKind; message: string } {
  if (status === 401) return { kind: 'unauthorized', message: ERROR_MESSAGES.unauthorized };
  if (status === 403) {
    return { kind: 'forbidden', message: isGeneric(backendMessage) ? ERROR_MESSAGES.forbidden : backendMessage! };
  }
  if (status === 404) {
    return { kind: 'not_found', message: isGeneric(backendMessage) ? ERROR_MESSAGES.not_found : backendMessage! };
  }
  if (status === 408 || status === 504) return { kind: 'timeout', message: ERROR_MESSAGES.timeout };
  // 502/503 come from a proxy or a backend that is still starting: treat as offline.
  if (status === 502 || status === 503) return { kind: 'offline', message: ERROR_MESSAGES.offline };
  // Internal error details are not useful to operators and may expose internals.
  if (status >= 500) return { kind: 'server', message: ERROR_MESSAGES.server };
  return { kind: 'client', message: isGeneric(backendMessage) ? ERROR_MESSAGES.client : backendMessage! };
}

export function classifyNetworkError(error: unknown): { kind: ApiErrorKind; message: string } {
  if (error instanceof Error && error.name === 'AbortError') {
    return { kind: 'timeout', message: ERROR_MESSAGES.timeout };
  }
  // fetch() rejects with a TypeError ("Failed to fetch", "NetworkError when
  // attempting to fetch resource", "Load failed") whenever no response arrived.
  if (error instanceof TypeError) return { kind: 'offline', message: ERROR_MESSAGES.offline };
  return { kind: 'unknown', message: ERROR_MESSAGES.unknown };
}

/** The kind of any thrown value, including errors not raised by apiService. */
export function errorKind(error: unknown): ApiErrorKind {
  if (error instanceof ApiError) return error.kind;
  return classifyNetworkError(error).kind;
}

/** A message safe to show a user for any thrown value. */
export function friendlyMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message && !(error instanceof TypeError)) return error.message;
  return ERROR_MESSAGES[errorKind(error)];
}

export const isConnectionError = (error: unknown) => {
  const kind = errorKind(error);
  return kind === 'offline' || kind === 'timeout';
};
