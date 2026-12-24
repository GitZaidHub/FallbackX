import type {ProviderName} from './types';

export enum ProviderErrorCategory {
  AUTHENTICATION = 'AUTHENTICATION',
  RATE_LIMIT = 'RATE_LIMIT',
  TIMEOUT = 'TIMEOUT',
  UNAVAILABLE = 'UNAVAILABLE',
  INVALID_REQUEST = 'INVALID_REQUEST',
  MODEL_NOT_FOUND = 'MODEL_NOT_FOUND',
  NETWORK = 'NETWORK',
  UNCONFIGURED = 'UNCONFIGURED',
  UNKNOWN = 'UNKNOWN',
}

export interface ProviderErrorOptions {
  provider: ProviderName;
  category: ProviderErrorCategory;
  statusCode: number;
  retryable: boolean;
  upstreamStatus?: number;
  retryAfterMs?: number;
}

export class ProviderError extends Error {
  public readonly provider: ProviderName;
  public readonly category: ProviderErrorCategory;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly upstreamStatus?: number;
  public readonly retryAfterMs?: number;

  constructor(message: string, options: ProviderErrorOptions) {
    super(message);
    this.name = 'ProviderError';
    this.provider = options.provider;
    this.category = options.category;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable;
    if (options.upstreamStatus !== undefined) {
      this.upstreamStatus = options.upstreamStatus;
    }
    if (options.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface HttpStatusClassification {
  category: ProviderErrorCategory;
  retryable: boolean;
  clientStatusCode: number;
}

export function classifyHttpStatus(status: number): HttpStatusClassification {
  if (status === 401 || status === 403) {
    return {
      category: ProviderErrorCategory.AUTHENTICATION,
      retryable: false,
      clientStatusCode: 502,
    };
  }

  if (status === 404) {
    return {
      category: ProviderErrorCategory.MODEL_NOT_FOUND,
      retryable: false,
      clientStatusCode: 404,
    };
  }

  if (status === 400 || status === 422) {
    return {
      category: ProviderErrorCategory.INVALID_REQUEST,
      retryable: false,
      clientStatusCode: 400,
    };
  }

  if (status === 429) {
    return {
      category: ProviderErrorCategory.RATE_LIMIT,
      retryable: true,
      clientStatusCode: 429,
    };
  }

  if (status === 408 || status === 504) {
    return {
      category: ProviderErrorCategory.TIMEOUT,
      retryable: true,
      clientStatusCode: 504,
    };
  }

  if (status === 500 || status === 502 || status === 503 || status === 529) {
    return {
      category: ProviderErrorCategory.UNAVAILABLE,
      retryable: true,
      clientStatusCode: 503,
    };
  }

  return {
    category: ProviderErrorCategory.UNKNOWN,
    retryable: status >= 500,
    clientStatusCode: status >= 400 && status < 500 ? status : 502,
  };
}

const MAX_RETRY_AFTER_MS = 120_000;

export function parseRetryAfterMs(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) {
    return undefined;
  }

  const trimmed = headerValue.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1000);
    return ms >= 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : undefined;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) {
    return undefined;
  }

  const deltaMs = parsedDate - Date.now();
  return deltaMs > 0 ? Math.min(deltaMs, MAX_RETRY_AFTER_MS) : 0;
}
