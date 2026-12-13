import {
  Server,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";

import type {
  SafeHttpDeps,
  SafeHttpRawResponse,
  SafeHttpRequestDispatchInput,
} from "../modules/core/safe-http";
import type { CallToolResult } from "@modelcontextprotocol/server";

/**
 * Issue #45: an in-process MCP server (the official SDK server on its
 * streamable-HTTP transport) behind safe-http's `requestImpl`. It enforces
 * the real protocol: `initialize` first, then the `Mcp-Session-Id` it
 * issued on every request. No socket is opened.
 */
export interface FakeMcpServerOptions {
  /** Raw `tools/list` entries (exotic schemas allowed). */
  tools?: Record<string, unknown>[];
  /** Answers `tools/call`; a throw becomes a JSON-RPC error. */
  onCallTool?: (
    name: string,
    args: Record<string, unknown>,
  ) => CallToolResult | Promise<CallToolResult>;
  /** Replaces the server's answer to one JSON-RPC request (e.g. HTTP 500). */
  override?: (rpc: {
    method: string;
    id: unknown;
  }) => SafeHttpRawResponse | undefined;
  /** Respond with JSON instead of an SSE stream. */
  jsonResponse?: boolean;
}

export interface FakeMcpRequest {
  httpMethod: string;
  rpcMethod: string | null;
  sessionId: string | null;
  protocolVersion: string | null;
  authorization: string | null;
  timeoutMs: number;
  maxBytes: number;
}

export interface FakeMcpServer {
  safeHttpDeps: SafeHttpDeps;
  requests: FakeMcpRequest[];
  /** Session ids the server issued, and the ones a client closed (DELETE). */
  issuedSessions: string[];
  closedSessions: string[];
}

export function createFakeMcpServer(
  options: FakeMcpServerOptions = {},
): FakeMcpServer {
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const requests: FakeMcpRequest[] = [];
  const issuedSessions: string[] = [];
  const closedSessions: string[] = [];

  const openSession = async () => {
    const server = new Server(
      { name: "fake-mcp", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/call", async (request) => {
      if (!options.onCallTool) {
        throw new Error(`Unknown tool ${request.params.name}`);
      }
      return options.onCallTool(
        request.params.name,
        request.params.arguments ?? {},
      );
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: options.jsonResponse ?? false,
      onsessioninitialized: (sessionId) => {
        issuedSessions.push(sessionId);
        sessions.set(sessionId, transport);
      },
      onsessionclosed: (sessionId) => {
        closedSessions.push(sessionId);
        sessions.delete(sessionId);
      },
    });
    await server.connect(transport);
    return transport;
  };

  const requestImpl = async (
    input: SafeHttpRequestDispatchInput,
  ): Promise<SafeHttpRawResponse> => {
    const sessionId = input.headers["mcp-session-id"] ?? null;
    const rpc = readRpc(input.body);
    const rpcMethod = rpc?.method ?? null;
    requests.push({
      httpMethod: input.method,
      rpcMethod,
      sessionId,
      protocolVersion: input.headers["mcp-protocol-version"] ?? null,
      authorization: input.headers.authorization ?? null,
      timeoutMs: input.timeoutMs,
      maxBytes: input.maxBytes,
    });

    const overridden = rpc ? options.override?.(rpc) : undefined;
    if (overridden) {
      return overridden;
    }

    const transport = sessionId
      ? sessions.get(sessionId)
      : rpcMethod === "initialize"
        ? await openSession()
        : undefined;
    if (!transport) {
      return jsonRpcReply(sessionId ? 404 : 400, {
        id: null,
        error: { code: -32000, message: "No valid session" },
      });
    }
    // Answered here, in the session, so tests can serve entries the spec's
    // Tool schema would reject.
    if (rpc?.method === "tools/list") {
      return jsonRpcReply(200, {
        id: rpc.id,
        result: { tools: options.tools ?? [] },
      });
    }

    const response = await transport.handleRequest(
      new Request(input.url, {
        method: input.method,
        headers: input.headers,
        body: input.body,
      }),
    );
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return {
      status: response.status,
      headers,
      bodyBuffer: Buffer.from(await response.arrayBuffer()),
    };
  };

  return {
    safeHttpDeps: {
      resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
      requestImpl,
    },
    requests,
    issuedSessions,
    closedSessions,
  };
}

function jsonRpcReply(
  status: number,
  message: Record<string, unknown>,
): SafeHttpRawResponse {
  return {
    status,
    headers: { "content-type": "application/json" },
    bodyBuffer: Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message })),
  };
}

function readRpc(
  body: string | undefined,
): { method: string; id: unknown } | null {
  if (!body) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" &&
      parsed !== null &&
      "method" in parsed &&
      typeof parsed.method === "string"
      ? { method: parsed.method, id: "id" in parsed ? parsed.id : undefined }
      : null;
  } catch {
    return null;
  }
}
