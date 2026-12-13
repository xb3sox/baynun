import { describe, expect, it } from "vitest";

import { createFakeMcpServer } from "../../test/fake-mcp-server";
import { executeMcpToolSandboxed } from "./executor";
import { createSafeMcpFetch } from "./mcp-client";
import { listMcpServerTools } from "./mcp-registry";

import type { McpToolConfig } from "@workspace/db/schema";

const SECRET = "mcp_live_secret_45";

const CONFIG: McpToolConfig = {
  kind: "mcp",
  serverUrl: "https://mcp.partner.example/rpc",
  toolName: "get_order",
  allowedHosts: ["mcp.partner.example"],
  timeoutMs: 5000,
  maxResponseBytes: 4096,
};

function callGetOrder(
  server: ReturnType<typeof createFakeMcpServer>,
  config: McpToolConfig = CONFIG,
) {
  return executeMcpToolSandboxed(
    {
      config,
      args: { orderId: "A-1" },
      primarySecretValue: SECRET,
      secretsToRedact: [SECRET],
    },
    { safeHttpDeps: server.safeHttpDeps },
  );
}

describe("Issue #45: MCP calls use the SDK streamable-HTTP client", () => {
  it.each([
    ["SSE", false],
    ["JSON", true],
  ])(
    "initializes a session, then calls the tool in it (%s responses)",
    async (_label, jsonResponse) => {
      const server = createFakeMcpServer({
        jsonResponse,
        onCallTool: (name, args) => ({
          content: [
            {
              type: "text",
              text: `${name}:${String(args.orderId)} token=${SECRET}`,
            },
          ],
        }),
      });

      const outcome = await callGetOrder(server);

      expect(outcome.status).toBe(200);
      expect(outcome.result).toEqual({
        content: [{ type: "text", text: "get_order:A-1 token=[REDACTED]" }],
      });

      const rpcMethods = server.requests.map(
        (r) => `${r.httpMethod} ${r.rpcMethod ?? "-"}`,
      );
      expect(rpcMethods).toEqual([
        "POST initialize",
        "POST notifications/initialized",
        "POST tools/call",
        "DELETE -",
      ]);

      const [sessionId] = server.issuedSessions;
      expect(sessionId).toBeTruthy();
      const [initialize, ...inSession] = server.requests;
      expect(initialize?.sessionId).toBeNull();
      for (const request of inSession) {
        expect(request.sessionId).toBe(sessionId);
        expect(request.protocolVersion).toBeTruthy();
      }
      // The session is closed when the call is done.
      expect(server.closedSessions).toEqual([sessionId]);
      for (const request of server.requests) {
        expect(request.authorization).toBe(`Bearer ${SECRET}`);
        // safe-http limits from the tool config apply to every request.
        expect(request.maxBytes).toBe(4096);
        expect(request.timeoutMs).toBeLessThanOrEqual(5000);
      }
    },
  );

  it("never opens the standalone GET stream", async () => {
    const server = createFakeMcpServer({
      onCallTool: () => ({ content: [] }),
    });
    await callGetOrder(server);
    expect(server.requests.some((r) => r.httpMethod === "GET")).toBe(false);
  });

  it("refuses hosts outside the allowlist and private IPs without a request", async () => {
    const server = createFakeMcpServer({
      onCallTool: () => ({ content: [] }),
    });
    await expect(
      callGetOrder(server, { ...CONFIG, allowedHosts: ["other.example"] }),
    ).rejects.toMatchObject({ code: "ssrf.host_not_allowlisted" });

    await expect(
      executeMcpToolSandboxed(
        { config: CONFIG, args: {}, secretsToRedact: [] },
        {
          safeHttpDeps: {
            ...server.safeHttpDeps,
            resolveDns: async () => [{ address: "169.254.169.254", family: 4 }],
          },
        },
      ),
    ).rejects.toMatchObject({ code: "ssrf.blocked_private_ip" });
    expect(server.requests).toHaveLength(0);
  });

  it("maps a tool's JSON-RPC error to mcp.tool_execution_error, redacted", async () => {
    const server = createFakeMcpServer({
      onCallTool: () => {
        throw new Error(`upstream rejected ${SECRET}`);
      },
    });
    const error = await callGetOrder(server).catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 502,
      code: "mcp.tool_execution_error",
      message: expect.stringContaining("[REDACTED]"),
    });
    expect(error).not.toMatchObject({
      message: expect.stringContaining(SECRET),
    });
    expect(server.closedSessions).toHaveLength(1);
  });

  it("maps HTTP errors to mcp.remote_error with the body redacted", async () => {
    const server = createFakeMcpServer({
      override: ({ method }) =>
        method === "tools/call"
          ? {
              status: 500,
              headers: { "content-type": "text/plain" },
              bodyBuffer: Buffer.from(`boom ${SECRET}`),
            }
          : undefined,
    });
    const error = await callGetOrder(server).catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 502,
      code: "mcp.remote_error",
      message: expect.stringContaining("HTTP 500"),
    });
    expect(error).not.toMatchObject({
      message: expect.stringContaining(SECRET),
    });
  });

  it("fails when the server rejects the initialize handshake", async () => {
    const server = createFakeMcpServer({
      override: ({ method }) =>
        method === "initialize"
          ? { status: 200, headers: {}, bodyBuffer: Buffer.from("not json") }
          : undefined,
    });
    await expect(callGetOrder(server)).rejects.toMatchObject({
      status: 502,
      code: "mcp.invalid_response",
    });
    expect(
      server.requests.filter((r) => r.rpcMethod === "tools/call"),
    ).toHaveLength(0);
  });

  it("lists tools in a session, keeping exotic entries for the allowlist step", async () => {
    const server = createFakeMcpServer({
      tools: [
        {
          name: "get_order",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "exotic",
          description: { text: "not a string" },
          inputSchema: { properties: { flag: true } },
        },
      ],
    });
    const tools = await listMcpServerTools(
      {
        config: CONFIG,
        primarySecretValue: SECRET,
        secretsToRedact: [SECRET],
      },
      { safeHttpDeps: server.safeHttpDeps },
    );
    expect(tools.map((t) => t.name)).toEqual(["get_order", "exotic"]);
    expect(server.requests.map((r) => r.rpcMethod)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      null,
    ]);
    expect(server.requests[2]?.sessionId).toBe(server.issuedSessions[0]);
  });

  it("keeps one deadline for the whole session", async () => {
    const server = createFakeMcpServer({
      onCallTool: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return { content: [] };
      },
    });
    const startedAt = Date.now();
    await expect(
      callGetOrder(server, { ...CONFIG, timeoutMs: 1000 }),
    ).rejects.toMatchObject({ status: 504, code: "http.timeout" });
    expect(Date.now() - startedAt).toBeLessThan(1400);
  });
});

describe("createSafeMcpFetch", () => {
  const fetchFor = (server: ReturnType<typeof createFakeMcpServer>) =>
    createSafeMcpFetch(
      {
        serverUrl: CONFIG.serverUrl,
        allowedHosts: CONFIG.allowedHosts,
        maxBytes: 1024,
        deadline: Date.now() + 5000,
      },
      { safeHttpDeps: server.safeHttpDeps },
    );

  it("only reaches the configured endpoint with POST or DELETE", async () => {
    const server = createFakeMcpServer();
    const safeFetch = fetchFor(server);

    await expect(
      safeFetch("https://mcp.partner.example/.well-known/oauth", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toMatchObject({ code: "mcp.unexpected_request" });
    await expect(
      safeFetch(CONFIG.serverUrl, { method: "PUT", body: "{}" }),
    ).rejects.toMatchObject({ code: "mcp.unexpected_request" });
    expect((await safeFetch(CONFIG.serverUrl, { method: "GET" })).status).toBe(
      405,
    );
    expect(server.requests).toHaveLength(0);
  });

  it("stops once the session deadline has passed", async () => {
    const server = createFakeMcpServer();
    const safeFetch = createSafeMcpFetch(
      {
        serverUrl: CONFIG.serverUrl,
        allowedHosts: CONFIG.allowedHosts,
        maxBytes: 1024,
        deadline: Date.now() - 1,
      },
      { safeHttpDeps: server.safeHttpDeps },
    );
    await expect(
      safeFetch(CONFIG.serverUrl, { method: "POST", body: "{}" }),
    ).rejects.toMatchObject({ status: 504, code: "http.timeout" });
    expect(server.requests).toHaveLength(0);
  });
});
