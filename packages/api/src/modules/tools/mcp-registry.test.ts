import { describe, expect, it } from "vitest";

import { createFakeMcpServer } from "../../test/fake-mcp-server";
import {
  listMcpServerTools,
  selectAllowlistedMcpTools,
  toAgentToolName,
  toMcpToolRegistration,
} from "./mcp-registry";

import type { McpServerTool } from "./mcp-registry";

const CONFIG = {
  serverUrl: "https://mcp.example.com/rpc",
  allowedHosts: ["mcp.example.com"],
};

const SERVER_TOOLS: McpServerTool[] = [
  {
    name: "get_order",
    title: "Get order",
    description: "Look up an order",
    inputSchema: {
      type: "object",
      properties: {
        orderId: { type: "string", description: "Order id", maxLength: 64 },
        limit: { type: "integer", minimum: 1, maximum: 10 },
        status: { type: "string", enum: ["open", "closed"] },
        verbose: { type: "boolean" },
      },
      required: ["orderId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "refund_order",
    description: "Refund an order",
    inputSchema: {
      type: "object",
      properties: { orderId: { type: "string" } },
      required: ["orderId"],
    },
  },
];

describe("MCP server registration", () => {
  it("lists tools in an MCP session with the bearer secret", async () => {
    const server = createFakeMcpServer({ tools: SERVER_TOOLS });

    const tools = await listMcpServerTools(
      { config: CONFIG, primarySecretValue: "mcp-token", secretsToRedact: [] },
      { safeHttpDeps: server.safeHttpDeps },
    );

    expect(tools.map((t) => t.name)).toEqual(["get_order", "refund_order"]);
    expect(server.requests.map((r) => r.rpcMethod)).toContain("tools/list");
    for (const request of server.requests) {
      expect(request.authorization).toBe("Bearer mcp-token");
    }
  });

  it("refuses servers outside the host allowlist", async () => {
    const server = createFakeMcpServer();
    await expect(
      listMcpServerTools(
        {
          config: { ...CONFIG, allowedHosts: ["other.example.com"] },
          secretsToRedact: [],
        },
        { safeHttpDeps: server.safeHttpDeps },
      ),
    ).rejects.toThrow(/allowlist/);
    expect(server.requests).toHaveLength(0);
  });

  it("redacts secrets from remote errors and rejects bad results", async () => {
    const remote = createFakeMcpServer({
      override: ({ method }) =>
        method === "tools/list"
          ? {
              status: 500,
              headers: { "content-type": "text/plain" },
              bodyBuffer: Buffer.from("boom mcp-token"),
            }
          : undefined,
    });
    await expect(
      listMcpServerTools(
        {
          config: CONFIG,
          primarySecretValue: "mcp-token",
          secretsToRedact: ["mcp-token"],
        },
        { safeHttpDeps: remote.safeHttpDeps },
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes("HTTP 500") &&
        !error.message.includes("mcp-token"),
    );

    const invalid = createFakeMcpServer({
      override: ({ method, id }) =>
        method === "tools/list"
          ? {
              status: 200,
              headers: { "content-type": "application/json" },
              bodyBuffer: Buffer.from(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id,
                  result: { notTools: [] },
                }),
              ),
            }
          : undefined,
    });
    await expect(
      listMcpServerTools(
        { config: CONFIG, secretsToRedact: [] },
        { safeHttpDeps: invalid.safeHttpDeps },
      ),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("ignores malformed schemas on tools outside the allowlist", async () => {
    const server = createFakeMcpServer({
      tools: [
        ...SERVER_TOOLS,
        {
          name: "exotic",
          description: { text: "not a string" },
          inputSchema: { properties: { flag: true, s: { maxLength: 0 } } },
        },
      ],
    });

    const tools = await listMcpServerTools(
      { config: CONFIG, secretsToRedact: [] },
      { safeHttpDeps: server.safeHttpDeps },
    );

    expect(
      selectAllowlistedMcpTools(tools, ["get_order"]).map((t) => t.name),
    ).toEqual(["get_order"]);
    expect(() => selectAllowlistedMcpTools(tools, ["exotic"])).toThrow(
      /invalid definition/,
    );
  });

  it("keeps only allowlisted tools and requires each to exist", () => {
    expect(
      selectAllowlistedMcpTools(SERVER_TOOLS, ["get_order"]).map((t) => t.name),
    ).toEqual(["get_order"]);
    expect(() =>
      selectAllowlistedMcpTools(SERVER_TOOLS, ["get_order", "delete_all"]),
    ).toThrow(/delete_all/);
  });

  it("maps MCP input schemas to agent tool parameters", () => {
    const [getOrder, refund] = SERVER_TOOLS;
    if (!getOrder || !refund) throw new Error("fixtures missing");

    expect(toMcpToolRegistration(getOrder)).toEqual({
      name: "get_order",
      displayName: "Get order",
      description: "Look up an order",
      riskLevel: "read",
      toolName: "get_order",
      inputSchema: {
        properties: {
          orderId: {
            type: "string",
            required: true,
            description: "Order id",
            maxLength: 64,
          },
          limit: { type: "number", min: 1, max: 10 },
          status: { type: "enum", enumValues: ["open", "closed"] },
          verbose: { type: "boolean" },
        },
      },
    });
    expect(toMcpToolRegistration(refund).riskLevel).toBe("mutation");
  });

  it("rejects unsupported required params and skips optional ones", () => {
    const tool: McpServerTool = {
      name: "search",
      inputSchema: {
        properties: {
          filters: { type: "object" },
          query: { type: "string" },
        },
        required: [],
      },
    };
    expect(
      Object.keys(toMcpToolRegistration(tool).inputSchema.properties),
    ).toEqual(["query"]);
    expect(() =>
      toMcpToolRegistration({
        ...tool,
        inputSchema: {
          properties: tool.inputSchema?.properties ?? {},
          required: ["filters"],
        },
      }),
    ).toThrow(/filters/);
  });

  it("skips optional params with unparseable schemas", () => {
    const registration = toMcpToolRegistration({
      name: "search",
      inputSchema: {
        properties: { flag: true, query: { type: "string" } },
        required: [],
      },
    });
    expect(Object.keys(registration.inputSchema.properties)).toEqual(["query"]);
  });

  it("keeps string length bounds satisfiable", () => {
    const registration = toMcpToolRegistration({
      name: "note",
      inputSchema: {
        properties: { body: { type: "string", minLength: 3000 } },
        required: [],
      },
    });
    expect(registration.inputSchema.properties.body).toMatchObject({
      minLength: 3000,
      maxLength: 3000,
    });
  });

  it("rejects number bounds that cannot be satisfied", () => {
    expect(() =>
      toMcpToolRegistration({
        name: "range",
        inputSchema: {
          properties: { n: { type: "number", minimum: 10, maximum: 1 } },
          required: [],
        },
      }),
    ).toThrow(/unsupported input schema/);
  });

  it("derives valid agent tool names", () => {
    expect(toAgentToolName("Shop.GetOrder")).toBe("shop_getorder");
    expect(toAgentToolName("_x")).toBe("mcp_x");
  });
});
