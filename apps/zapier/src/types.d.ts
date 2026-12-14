/**
 * The slice of the Zapier platform runtime this app uses (`z`, `bundle`).
 * Kept local so the app and its tests need no Zapier package; the real
 * objects come from `zapier-platform-core` when Zapier runs the app.
 */

export interface ZapierRequestOptions {
  url: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  /** Return 4xx/5xx answers instead of throwing (Zapier option). */
  skipThrowForStatus?: boolean;
}

export interface ZapierResponse {
  status: number;
  data: unknown;
}

/** Zapier's key-value store shared across runs (`z.cache`); TTL in seconds. */
export interface ZapierCache {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown, ttl?: number) => Promise<unknown>;
}

export interface Z {
  request: (options: ZapierRequestOptions) => Promise<ZapierResponse>;
  /** Absent on older platform versions: the app then dedupes in memory. */
  cache?: ZapierCache;
}

export interface Bundle {
  authData: { apiKey?: string };
  /** Action fields; in `connectionLabel`, the auth test's result. */
  inputData: Record<string, unknown>;
  /** REST hooks: the Zap's URL Zapier wants events sent to. */
  targetUrl?: string;
  /** REST hooks: what `performSubscribe` returned (incl. the signing secret). */
  subscribeData?: { id?: string; secret?: string };
  /** REST hooks: the parsed body Wasil POSTed to `targetUrl`. */
  cleanedRequest?: unknown;
  /**
   * REST hooks: the request as received. Zapier prefixes header names with
   * `Http-` (`Http-X-Wasil-Signature`); `content` is the raw body.
   */
  rawRequest?: { headers?: Record<string, string>; content?: string };
}

/** A Wasil webhook body (`docs/api/public-v1.yaml`, `WebhookEvent`). */
export interface WasilEvent {
  id: string;
  type: string;
  createdAt: string;
  workspaceId: string;
  data: Record<string, unknown>;
}

export type Perform<T = unknown> = (z: Z, bundle: Bundle) => Promise<T>;

export interface InputField {
  key: string;
  label: string;
  required?: boolean;
  type?: "string" | "text" | "password";
  helpText?: string;
  dynamic?: string;
  choices?: Record<string, string>;
}

export interface Operation {
  type?: "hook" | "polling";
  inputFields?: InputField[];
  perform: Perform;
  performList?: Perform;
  performSubscribe?: Perform;
  performUnsubscribe?: Perform;
  sample: Record<string, unknown>;
}

export interface Action {
  key: string;
  noun: string;
  display: { label: string; description: string; hidden?: boolean };
  operation: Operation;
}
