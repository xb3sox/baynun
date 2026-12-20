import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import * as z from "zod";

import { eq } from "@workspace/db";
import { agent } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  HttpStatusCode,
  KNOWLEDGE_MAX_INLINE_CHARS,
  KNOWLEDGE_MAX_NAME_CHARS,
} from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { localize } from "../../middleware";
import { onError } from "../../utils/on-error";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { enqueueInlineSource } from "../knowledge/router";
import { getAgentStats } from "../overview/service";
import { enforceApiKey } from "./v1";

import type { AuthenticatedApiKey } from "./api-keys";
import type { CallToolResult } from "@modelcontextprotocol/server";

export const MCP_SERVER_NAME = "baynun";
export const MCP_SERVER_VERSION = "1.0.0";
export const MCP_STATS_PERIODS = [7, 30, 90] as const;

/** Scopes the MCP tools use. Unscoped (legacy) keys are refused. */
export const MCP_TOOL_SCOPES = {
  list_agents: "agents:read",
  add_knowledge_source: "knowledge:write",
  get_conversation_stats: "stats:read",
} as const;

export type McpToolName = keyof typeof MCP_TOOL_SCOPES;

interface McpCaller {
  key: AuthenticatedApiKey;
  auditMeta: { ipAddress: string | null; userAgent: string | null };
}

const listAgentsInput = z.object({});

const addKnowledgeInput = z.object({
  agentId: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(KNOWLEDGE_MAX_NAME_CHARS),
  content: z.string().trim().min(1).max(KNOWLEDGE_MAX_INLINE_CHARS),
});

const statsInput = z.object({
  days: z
    .union([z.literal(7), z.literal(30), z.literal(90)])
    .default(30)
    .describe("Period in days: 7, 30 or 90"),
  agentId: z.string().trim().min(1).max(128).optional(),
});

/**
 * Baynun MCP server (#591), under `POST /api/v1/mcp` (streamable HTTP,
 * stateless). Authenticated with a scoped workspace API key; every request
 * is rate limited and every tool call is written to the audit log.
 */
export const mcpRouter = new Hono()
  .use(localize)
  .onError(onError)
  .all("/", enforceApiKey, async (c) => {
    const key = c.var.apiKey;
    if (key.scopes.length === 0) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "api.mcp_scoped_key_required",
        message: "The MCP server needs an API key created with scopes",
      });
    }
    const caller: McpCaller = { key, auditMeta: extractRequestAuditMeta(c) };

    if (c.req.method === "POST") {
      const rpc = parseRpc(await c.req.raw.clone().text());
      // One message per request, so the rate limit counts every call.
      if (Array.isArray(rpc)) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "api.mcp_batch_unsupported",
          message: "Send one JSON-RPC message per request",
        });
      }
      // The SDK refuses these before the tool callback runs: audit them here.
      await auditRejectedCall(caller, rpc);
    }

    const handler = createMcpHandler(() => buildMcpServer(caller), {
      responseMode: "json",
      keepAliveMs: 0,
      // The app-wide body limit applies first; this only bounds the SDK.
      maxRequestBodySize: 2 * 1024 * 1024,
      onerror: (error) =>
        logger.warn({ errorName: error.name }, "MCP request rejected"),
    });
    try {
      return await handler.fetch(c.req.raw);
    } finally {
      await handler.close();
    }
  });

/** The tools this key's scopes allow; the rest are not listed. */
export function buildMcpServer(caller: McpCaller): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  const allows = (tool: McpToolName) =>
    caller.key.scopes.includes(MCP_TOOL_SCOPES[tool]);

  if (allows("list_agents")) {
    server.registerTool(
      "list_agents",
      {
        title: "List agents",
        description: "Lists the workspace's AI agents (id, name, status).",
        inputSchema: listAgentsInput,
        annotations: { readOnlyHint: true },
      },
      () =>
        runAudited(caller, "list_agents", null, async () => {
          const agents = await db
            .select({
              id: agent.id,
              name: agent.name,
              status: agent.status,
              createdAt: agent.createdAt,
            })
            .from(agent)
            .where(eq(agent.workspaceId, caller.key.workspaceId))
            .orderBy(agent.createdAt, agent.id);
          return { agents };
        }),
    );
  }

  if (allows("add_knowledge_source")) {
    server.registerTool(
      "add_knowledge_source",
      {
        title: "Add a knowledge source",
        description:
          "Adds a text article to an agent's knowledge and queues it for indexing.",
        inputSchema: addKnowledgeInput,
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      (args) =>
        runAudited(caller, "add_knowledge_source", args.agentId, async () => {
          const queued = await enqueueInlineSource({
            workspaceId: caller.key.workspaceId,
            agentId: args.agentId,
            actor: { type: "system", id: caller.key.id },
            auditMeta: caller.auditMeta,
            body: {
              name: args.name,
              content: args.content,
              type: "text",
              contentType: "text/plain",
            },
          });
          return { ...queued, status: "queued" };
        }),
    );
  }

  if (allows("get_conversation_stats")) {
    server.registerTool(
      "get_conversation_stats",
      {
        title: "Conversation stats",
        description:
          "Conversations, AI replies and unanswered questions per agent in the last 7, 30 or 90 days (UTC).",
        inputSchema: statsInput,
        annotations: { readOnlyHint: true },
      },
      (args) =>
        runAudited(
          caller,
          "get_conversation_stats",
          args.agentId ?? null,
          async () => {
            const stats = await getAgentStats(
              caller.key.workspaceId,
              args.days,
            );
            if (!args.agentId) return { days: args.days, agents: stats };
            const one = stats.filter((row) => row.agentId === args.agentId);
            if (one.length === 0) {
              throw new HttpException(HttpStatusCode.NOT_FOUND, {
                code: "error.not_found",
                message: "Agent not found",
              });
            }
            return { days: args.days, agents: one };
          },
        ),
    );
  }

  return server;
}

/**
 * Runs a tool and records it (outcome included) in the workspace audit log.
 * Known errors become a tool error the model can read; others stay generic.
 */
async function runAudited(
  caller: McpCaller,
  tool: McpToolName,
  agentId: string | null,
  run: () => Promise<Record<string, unknown>>,
): Promise<CallToolResult> {
  let result: CallToolResult;
  let errorCode: string | null = null;
  try {
    const data = await run();
    result = {
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
    };
  } catch (error) {
    errorCode =
      error instanceof HttpException ? (error.code ?? "error") : "internal";
    const message =
      error instanceof HttpException && error.message
        ? error.message
        : "The tool failed";
    if (errorCode === "internal") {
      logger.error(
        { tool, errorName: error instanceof Error ? error.name : "Error" },
        "MCP tool failed",
      );
    }
    result = {
      isError: true,
      content: [{ type: "text", text: `${errorCode}: ${message}` }],
    };
  }

  await recordToolAudit(
    caller,
    tool,
    agentId,
    errorCode ? "error" : "ok",
    errorCode,
  );
  return result;
}

/**
 * One `mcp.tool_called` audit row. A failed audit write is logged, not
 * thrown: the tool already ran, and an error would make clients retry it.
 */
async function recordToolAudit(
  caller: McpCaller,
  tool: McpToolName,
  agentId: string | null,
  outcome: "ok" | "error" | "forbidden" | "invalid",
  errorCode: string | null = null,
): Promise<void> {
  try {
    await recordAuditEvent({
      workspaceId: caller.key.workspaceId,
      actorType: "system",
      actorId: caller.key.id,
      action: "mcp.tool_called",
      resourceType: "api_key",
      resourceId: caller.key.id,
      ...caller.auditMeta,
      diff: { tool, agentId, outcome, ...(errorCode ? { errorCode } : {}) },
    });
  } catch (error) {
    logger.error(
      { tool, errorName: error instanceof Error ? error.name : "Error" },
      "MCP audit event not recorded",
    );
  }
}

function parseRpc(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

const isMcpToolName = (name: unknown): name is McpToolName =>
  typeof name === "string" && Object.hasOwn(MCP_TOOL_SCOPES, name);

/** Same schemas the tools register, so the SDK rejects exactly these. */
const MCP_TOOL_INPUTS: Record<McpToolName, z.ZodType> = {
  list_agents: listAgentsInput,
  add_knowledge_source: addKnowledgeInput,
  get_conversation_stats: statsInput,
};

/**
 * Audits a known `tools/call` the SDK refuses before the tool callback:
 * outside the key's scopes (not registered) or with invalid arguments.
 */
async function auditRejectedCall(
  caller: McpCaller,
  rpc: unknown,
): Promise<void> {
  const call = toolCall(rpc);
  if (!call) return;
  const { name, args } = call;
  if (!caller.key.scopes.includes(MCP_TOOL_SCOPES[name])) {
    await recordToolAudit(caller, name, null, "forbidden");
    return;
  }
  if (!MCP_TOOL_INPUTS[name].safeParse(args ?? {}).success) {
    await recordToolAudit(caller, name, null, "invalid", "invalid_params");
  }
}

/** The known tool and raw arguments of a `tools/call`, if it is one. */
function toolCall(rpc: unknown): { name: McpToolName; args: unknown } | null {
  if (typeof rpc !== "object" || rpc === null) return null;
  if (!("method" in rpc) || rpc.method !== "tools/call") return null;
  if (!("params" in rpc) || typeof rpc.params !== "object" || !rpc.params) {
    return null;
  }
  const name = "name" in rpc.params ? rpc.params.name : undefined;
  if (!isMcpToolName(name)) return null;
  const args = "arguments" in rpc.params ? rpc.params.arguments : undefined;
  return { name, args };
}
