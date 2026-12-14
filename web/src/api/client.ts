// SPDX-License-Identifier: AGPL-3.0-only
// Minimal JSON client for /api/v1. Errors are RFC 9457 problems (SPEC §8).
import type { Problem } from '@watchlog/api-types';

export const API_BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    /** HTTP status, or 0 when the backend could not be reached. */
    readonly status: number,
    readonly problem?: Problem,
    /** Seconds the server asked us to wait (Retry-After), on a 429 or 503. */
    readonly retryAfter?: number,
  ) {
    super(problem?.detail ?? problem?.title ?? (status === 0 ? 'Network error' : `HTTP ${status}`));
  }
}

let unauthorizedHandler: (() => void) | undefined;
let readOnlyHandler: ((message: string) => void) | undefined;
let restrictedHandler: ((type: string) => void) | undefined;

/** Called when an authenticated request returns 401 (for example an expired session). */
export function setUnauthorizedHandler(handler: () => void): void {
  unauthorizedHandler = handler;
}

/** Called with the server's message when a change is refused by the read-only demo (ADR-122). */
export function setReadOnlyHandler(handler: (message: string) => void): void {
  readOnlyHandler = handler;
}

/**
 * Cloud (ADR-175): called with the problem type when a request is refused because the
 * account must set up 2FA or verify its email first. Community never answers these.
 */
export function setRestrictedHandler(handler: (type: string) => void): void {
  restrictedHandler = handler;
}

/** The gates a Cloud session can answer 403 with (ADR-175). */
export const RESTRICTED_TYPES = [
  'urn:watchlog:problem:mfa-setup-required',
  'urn:watchlog:problem:email-verification-required',
] as const;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const hasBody = options.body !== undefined;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers: hasBody ? { 'content-type': 'application/json' } : {},
      body: hasBody ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(0);
  }

  const isJson = res.headers.get('content-type')?.includes('json') ?? false;
  const data: unknown = res.status === 204 || !isJson ? undefined : await res.json();
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) unauthorizedHandler?.();
    const err = new ApiError(
      res.status,
      data as Problem | undefined,
      retryAfterSeconds(res.headers.get('retry-after')),
    );
    if (isDemoReadOnly(err)) readOnlyHandler?.(err.problem?.message ?? err.message);
    const type = err.problem?.type;
    if (res.status === 403 && type && (RESTRICTED_TYPES as readonly string[]).includes(type))
      restrictedHandler?.(type);
    throw err;
  }
  return data as T;
}

/** Machine-readable problem types returned by the backend (RFC 9457 `type`). */
export const ProblemType = {
  nameTaken: 'urn:watchlog:problem:name-taken',
  tokenLimit: 'urn:watchlog:problem:token-limit',
  /** An API token used outside its read scope (ADR-125). */
  tokenScope: 'urn:watchlog:problem:token-scope',
  /** An API token and a session cookie on one request (ADR-125). */
  tokenWithSession: 'urn:watchlog:problem:token-with-session',
  telegramUnreachable: 'urn:watchlog:problem:telegram-unreachable',
  demoReadOnly: 'urn:watchlog:problem:demo-read-only',
  /** The live demo is over capacity: retried by itself (ADR-206). */
  demoBusy: 'urn:watchlog:problem:demo-busy',
  /** Cloud: the action needs a verified email address first (an uptime monitor, ADR-290). */
  emailUnverified: 'urn:watchlog:problem:email-unverified',
} as const;

/** Retry-After as seconds: a number, or an HTTP date from now; undefined when absent. */
export function retryAfterSeconds(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * The server is busy, not broken (ADR-206): a 429, or a 503 that says it clears by itself
 * (Retry-After, the demo's `demo-busy`, or a proxy's page rather than our JSON problem).
 * A 503 problem without Retry-After (metrics storage down or not set up) stays an error.
 */
export function isBusy(err: unknown): err is ApiError {
  if (!(err instanceof ApiError)) return false;
  if (err.status === 429) return true;
  if (err.status !== 503) return false;
  return err.retryAfter !== undefined || !err.problem || err.problem.type === ProblemType.demoBusy;
}

/** The read-only demo refused a change (ADR-122). */
export const DEMO_READ_ONLY_CODE = 'demo_read_only';

export function hasProblemType(err: unknown, type: string): boolean {
  return err instanceof ApiError && err.problem?.type === type;
}

/** A change the read-only demo refused (403 `demo_read_only`, ADR-122). */
export function isDemoReadOnly(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status === 403 &&
    (err.problem?.code === DEMO_READ_ONLY_CODE || err.problem?.type === ProblemType.demoReadOnly)
  );
}
