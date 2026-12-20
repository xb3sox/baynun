import {
  Client,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { safeHttpRequest } from "../core/safe-http";
import { redactSecretValues } from "./secrets-vault";

import type { SafeHttpDeps } from "../core/safe-http";
import type { FetchLike, RequestOptions } from "@modelcontextprotocol/client";

const CLIENT_INFO = { name: "baynun", version: "1.0.0" };

/** Session teardown (DELETE) never holds a finished call for long. */
const TERMINATE_TIMEOUT_MS = 2000;

/** Statuses a `Response` must be built without a body. */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export interface McpSessionInput {
  serverUrl: string;
  allowedHosts: string[];
  /** Budget for the whole session: handshake, call and teardown. */
  timeoutMs: number;
  /** Cap on each response body. */
  maxBytes: number;
  primarySecretValue?: string;
  secretsToRedact: string[];
}

/**
 * Issue #45: runs `run` in an MCP session opened by the SDK client over
 * streamable HTTP (`initialize`, then the server's `Mcp-Session-Id` on
 * every request), and closes the session after. Every request goes through
 * safe-http (allowlist, SSRF checks, no redirects, size cap); the whole
 * session shares one deadline. Errors become redacted `HttpException`s.
 */
export async function withMcpClient<T>(
  input: McpSessionInput,
  run: (client: Client, requestOptions: () => RequestOptions) => Promise<T>,
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (input.primarySecretValue) {
    if (/[\r\n\0]/.test(input.primarySecretValue)) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.invalid_headers",
        message: "Primary secret contains forbidden control characters",
      });
    }
    headers.authorization = `Bearer ${input.primarySecretValue}`;
  }

  let endpoint: URL;
  try {
    endpoint = new URL(input.serverUrl);
  } catch {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "ssrf.invalid_url",
      message: "Invalid target URL",
    });
  }

  const deadline = Date.now() + input.timeoutMs;
  const requestOptions = (): RequestOptions => ({
    timeout: Math.max(1, deadline - Date.now()),
  });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: createSafeMcpFetch({ ...input, deadline }, deps),
    requestInit: { headers },
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 0,
      maxReconnectionDelay: 0,
      reconnectionDelayGrowFactor: 1,
    },
  });
  // No sampling, roots or elicitation: the server cannot call back.
  const client = new Client(CLIENT_INFO, { capabilities: {} });

  try {
    await client.connect(transport, requestOptions());
    return await run(client, requestOptions);
  } catch (error) {
    throw toMcpHttpException(error, input.secretsToRedact);
  } finally {
    await transport.terminateSession().catch(() => undefined);
    await client.close().catch(() => undefined);
  }
}

/**
 * The SDK transport's `fetch`: only the configured endpoint, only POST
 * (messages) and DELETE (session end), through safe-http. A GET (the
 * optional server-to-client stream) is answered 405 locally, which the
 * spec allows: these sessions are one call long.
 */
export function createSafeMcpFetch(
  input: Pick<McpSessionInput, "serverUrl" | "allowedHosts" | "maxBytes"> & {
    deadline: number;
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): FetchLike {
  const endpoint = new URL(input.serverUrl).href;

  return async (url, init) => {
    if (new URL(url).href !== endpoint) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "mcp.unexpected_request",
        message: "MCP client may only call the configured server URL",
      });
    }
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") {
      return new Response(null, { status: 405 });
    }
    if (method !== "POST" && method !== "DELETE") {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "mcp.unexpected_request",
        message: `MCP client may not send ${method} requests`,
      });
    }
    const body = init?.body ?? undefined;
    if (body !== undefined && typeof body !== "string") {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "mcp.unexpected_request",
        message: "MCP request body must be JSON text",
      });
    }
    const remainingMs = input.deadline - Date.now();
    if (remainingMs <= 0) {
      throw new HttpException(HttpStatusCode.GATEWAY_TIMEOUT, {
        code: "http.timeout",
        message: "MCP server did not answer in time",
      });
    }

    const response = await safeHttpRequest(
      {
        url: endpoint,
        method,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body,
        requireHttps: true,
        allowedHosts: input.allowedHosts,
        maxRedirects: 0,
        sameOriginOnly: true,
        timeoutMs:
          method === "DELETE"
            ? Math.min(remainingMs, TERMINATE_TIMEOUT_MS)
            : remainingMs,
        maxBytes: input.maxBytes,
      },
      deps.safeHttpDeps,
    );
    return toFetchResponse(response);
  };
}

function toFetchResponse(response: {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  bodyBuffer: Buffer;
}): Response {
  if (response.status < 200 || response.status > 599) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "mcp.remote_error",
      message: `MCP server returned HTTP ${response.status}`,
    });
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(response.headers)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) {
        headers.append(name, item);
      }
    }
  }
  const body = NULL_BODY_STATUSES.has(response.status)
    ? null
    : new Uint8Array(response.bodyBuffer);
  return new Response(body, { status: response.status, headers });
}

function toMcpHttpException(
  error: unknown,
  secretsToRedact: string[],
): HttpException {
  if (error instanceof HttpException) {
    return error;
  }
  const redact = (text: string) =>
    redactSecretValues(text, secretsToRedact).slice(0, 300);

  if (error instanceof SdkHttpError) {
    const text = typeof error.data.text === "string" ? error.data.text : "";
    return new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "mcp.remote_error",
      message: `MCP server returned HTTP ${error.status}: ${redact(text)}`,
    });
  }
  if (error instanceof ProtocolError) {
    return new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "mcp.remote_error",
      message: redact(error.message),
    });
  }
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
    return new HttpException(HttpStatusCode.GATEWAY_TIMEOUT, {
      code: "http.timeout",
      message: "MCP server did not answer in time",
    });
  }
  return new HttpException(HttpStatusCode.BAD_GATEWAY, {
    code: "mcp.invalid_response",
    message: `MCP server returned an invalid response: ${redact(
      error instanceof Error ? error.message : String(error),
    )}`,
  });
}
