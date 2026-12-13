import { tool } from "ai";

import { and, eq, gte, inArray } from "@workspace/db";
import { agentTool, toolInvocation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { invokeAgentTool } from "../tools/executor";
import { buildRuntimeArgsSchema } from "../tools/schema-builder";
import { neutralizeDirectiveTokens } from "./directives";
import { screenUntrustedResult } from "./injection-guard";
import { checkToolCallProvenance } from "./tool-call-policy";
import {
  declaredFieldValues,
  shapeActionResult,
  UNTRUSTED_DATA_KEY,
  UNTRUSTED_DATA_NOTICE,
} from "./untrusted-data";

import type { SafeHttpDeps } from "../core/safe-http";
import type { TurnTaint } from "./tool-call-policy";
import type {
  SelectAgentTool,
  ToolParameterSchema,
} from "@workspace/db/schema";
import type { ToolSet } from "ai";

/**
 * Issue #364: a chat turn may call the agent's enabled HTTP actions as
 * tools; issue #45: its enabled MCP tools too. Steps = tool rounds + the
 * final answer.
 */
export const CHAT_ACTION_MAX_STEPS = 4;

/**
 * Most action calls one chat turn may make: a step can call several tools
 * at once, so the step bound alone does not bound the calls. Calls beyond
 * it are denied without running.
 */
export const CHAT_ACTION_MAX_CALLS = 5;

/** Longest tool result (serialized) the model reads back. */
const MAX_RESULT_CHARS = 4000;

export type ChatActionTool = Pick<
  SelectAgentTool,
  "id" | "name" | "description" | "inputSchema" | "kind"
> & {
  /** The response fields the model may read (issue #630); none: all. */
  responseSchema?: ToolParameterSchema;
};

/** One call, as logged on the reply (`message.metadata.toolCalls`). */
export interface ChatActionCall {
  toolId: string;
  name: string;
  status: "executed" | "failed" | "pending_approval" | "denied";
  /** The `tool_invocation` row (null when nothing was recorded). */
  invocationId: string | null;
  httpStatus?: number;
  error?: string;
}

type InvokeAgentTool = typeof invokeAgentTool;

/**
 * The agent's enabled tools, HTTP actions and MCP tools: the tools a chat
 * turn gets (issue #45). A row whose stored input schema cannot be built
 * is skipped and logged: one malformed action never breaks the agent's
 * turns.
 */
export async function loadChatActionTools(input: {
  workspaceId: string;
  agentId: string;
}): Promise<ChatActionTool[]> {
  const rows = await db
    .select({
      id: agentTool.id,
      name: agentTool.name,
      description: agentTool.description,
      inputSchema: agentTool.inputSchema,
      kind: agentTool.kind,
      config: agentTool.config,
    })
    .from(agentTool)
    .where(
      and(
        eq(agentTool.workspaceId, input.workspaceId),
        eq(agentTool.agentId, input.agentId),
        eq(agentTool.enabled, true),
      ),
    );
  return rows.flatMap(({ config, ...row }) => {
    try {
      buildRuntimeArgsSchema(row.inputSchema);
    } catch (error) {
      logger.warn(
        { error, toolId: row.id, workspaceId: input.workspaceId },
        "Chat action skipped: invalid input schema",
      );
      return [];
    }
    return [
      config.responseSchema
        ? { ...row, responseSchema: config.responseSchema }
        : row,
    ];
  });
}

/**
 * Which of `toolIds` were called on the conversation since `since` and
 * count as run: executed, or approved or waiting for a teammate (issue
 * #476). Failed, blocked and rejected calls do not count.
 */
export async function loadConversationToolCalls(input: {
  workspaceId: string;
  conversationId: string;
  toolIds: readonly string[];
  since: Date;
}): Promise<string[]> {
  if (input.toolIds.length === 0) return [];
  const rows = await db
    .selectDistinct({ toolId: toolInvocation.toolId })
    .from(toolInvocation)
    .where(
      and(
        eq(toolInvocation.workspaceId, input.workspaceId),
        eq(toolInvocation.conversationId, input.conversationId),
        inArray(toolInvocation.toolId, [...input.toolIds]),
        inArray(toolInvocation.status, [
          "executed",
          "approved",
          "pending_approval",
        ]),
        gte(toolInvocation.createdAt, input.since),
      ),
    );
  return rows.map((row) => row.toolId);
}

/**
 * AI SDK tools for a chat turn. Each call goes through `invokeAgentTool`
 * (enabled re-check, argument validation, approval gate, sandbox, audit),
 * which records a `tool_invocation` row on the conversation; `onCall`
 * gets the outcome for the reply's metadata. Failures and denials are
 * returned to the model as results, never thrown into the stream.
 *
 * With `policy` (issue #630): once the turn has untrusted content in it, a
 * call whose free values the visitor did not write is denied without
 * running (`tool.unrequested_call`), and every result read back taints the
 * rest of the turn.
 */
export function buildChatActionToolSet(input: {
  tools: ChatActionTool[];
  workspaceId: string;
  agentId: string;
  conversationId: string;
  onCall: (call: ChatActionCall) => void;
  invoke?: InvokeAgentTool;
  deps?: { safeHttpDeps?: SafeHttpDeps };
  policy?: { taint: TurnTaint; visitorText: string };
  /**
   * The declared response field values of each executed call, as the
   * model reads them (issue #682): their contacts may stay in the reply.
   */
  onDeclaredFields?: (values: readonly string[]) => void;
}): ToolSet {
  const invoke = input.invoke ?? invokeAgentTool;
  const toolSet: ToolSet = {};
  // One tool set per turn: this counts the turn's calls, parallel ones too.
  let callCount = 0;
  for (const action of input.tools) {
    toolSet[action.name] = tool({
      description: action.description,
      inputSchema: buildRuntimeArgsSchema(action.inputSchema),
      execute: async (args: Record<string, unknown>) => {
        callCount += 1;
        if (callCount > CHAT_ACTION_MAX_CALLS) {
          const call: ChatActionCall = {
            toolId: action.id,
            name: action.name,
            status: "denied",
            invocationId: null,
            error: "tool.call_limit",
          };
          input.onCall(call);
          return toModelResult(call, undefined);
        }
        const { policy } = input;
        const provenance = policy?.taint.isTainted()
          ? checkToolCallProvenance({
              args,
              inputSchema: action.inputSchema,
              visitorText: policy.visitorText,
            })
          : null;
        if (provenance && !provenance.requested) {
          const call: ChatActionCall = {
            toolId: action.id,
            name: action.name,
            status: "denied",
            invocationId: null,
            error: "tool.unrequested_call",
          };
          logger.warn(
            {
              toolId: action.id,
              workspaceId: input.workspaceId,
              conversationId: input.conversationId,
              unrequested: provenance.unrequested,
            },
            "Chat action denied: arguments the visitor did not write, after untrusted content",
          );
          input.onCall(call);
          return toModelResult(call, undefined);
        }
        const { body, ...call } = await runChatAction(
          invoke,
          input,
          action,
          args,
        );
        input.onCall(call);
        // Whatever the action returned is outside data from here on.
        const shape = {
          responseSchema: action.responseSchema,
          kind: action.kind,
        };
        const result = toModelResult(call, shapeActionResult(body, shape));
        if (call.status === "executed") {
          policy?.taint.mark();
          // Only values the model read whole (not past the result's cut).
          input.onDeclaredFields?.(
            declaredFieldValues(body, shape).filter((value) =>
              result.includes(JSON.stringify(value).slice(1, -1)),
            ),
          );
        }
        return result;
      },
    });
  }
  return toolSet;
}

/**
 * A flow's HTTP node (issue #494): the same path as the model's tool calls
 * (`invokeAgentTool`: enabled re-check, argument validation, approval gate,
 * SSRF-guarded egress, audit), with the inputs taken from the flow's
 * variables by name. Only one of the turn's tools (this agent's enabled
 * ones) runs; any other id is denied without a call.
 */
export async function runFlowAction(input: {
  tools: readonly ChatActionTool[];
  workspaceId: string;
  agentId: string;
  conversationId: string;
  toolId: string;
  variables: Readonly<Record<string, string>>;
  invoke?: InvokeAgentTool;
  deps?: { safeHttpDeps?: SafeHttpDeps };
}): Promise<ChatActionCall & { body?: unknown }> {
  const action = input.tools.find(
    (t) => t.id === input.toolId && t.kind === "http_action",
  );
  if (!action) {
    return {
      toolId: input.toolId,
      name: "",
      status: "denied",
      invocationId: null,
      error: "tool.unavailable",
    };
  }
  const args: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(
    action.inputSchema.properties,
  )) {
    const value = input.variables[name];
    if (value === undefined) continue;
    if (property.type === "number") {
      const number = Number(value);
      if (Number.isFinite(number)) args[name] = number;
    } else if (property.type === "boolean") {
      args[name] = ["true", "yes", "1"].includes(value.trim().toLowerCase());
    } else {
      args[name] = value;
    }
  }
  return runChatAction(input.invoke ?? invokeAgentTool, input, action, args);
}

/** A flow action takes its `success` exit: ran with a 2xx, or queued. */
export function flowActionSucceeded(call: ChatActionCall): boolean {
  if (call.status === "pending_approval") return true;
  if (call.status !== "executed") return false;
  return (
    call.httpStatus === undefined ||
    (call.httpStatus >= 200 && call.httpStatus < 300)
  );
}

async function runChatAction(
  invoke: InvokeAgentTool,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: string;
    deps?: { safeHttpDeps?: SafeHttpDeps };
  },
  action: ChatActionTool,
  args: Record<string, unknown>,
): Promise<ChatActionCall & { body?: unknown }> {
  const base = { toolId: action.id, name: action.name };
  // A failed or blocked call is recorded before the executor throws.
  let recordedId: string | null = null;
  try {
    const outcome = await invoke(
      {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        toolId: action.id,
        args,
        conversationId: input.conversationId,
      },
      {
        ...input.deps,
        onRecorded: (id) => {
          recordedId = id;
        },
      },
    );
    const invocationId = outcome.invocation?.id ?? null;
    if (!outcome.executed) {
      return { ...base, status: "pending_approval", invocationId };
    }
    const result = outcome.result ?? {};
    return {
      ...base,
      status: "executed",
      invocationId,
      httpStatus:
        typeof result.httpStatus === "number" ? result.httpStatus : undefined,
      // An MCP call's output is the server's `CallToolResult`.
      body: action.kind === "mcp" ? result.result : result.body,
    };
  } catch (error) {
    const isHttp = error instanceof HttpException;
    const denied =
      isHttp &&
      (error.status === HttpStatusCode.FORBIDDEN ||
        error.status === HttpStatusCode.NOT_FOUND);
    return {
      ...base,
      status: denied ? "denied" : "failed",
      invocationId: recordedId,
      error: isHttp ? error.code : "tool.execution_failed",
    };
  }
}

/**
 * What the model reads back: the response as data (issue #630), injected
 * text withheld, bounded, directive tokens neutralized.
 */
function toModelResult(call: ChatActionCall, body: unknown): string {
  const payload =
    call.status === "executed"
      ? {
          status: call.status,
          httpStatus: call.httpStatus,
          notice: UNTRUSTED_DATA_NOTICE,
          [UNTRUSTED_DATA_KEY]: body,
        }
      : call.status === "pending_approval"
        ? {
            status: call.status,
            note: "A teammate must approve this action before it runs.",
          }
        : call.error === "tool.unrequested_call"
          ? {
              status: call.status,
              error: call.error,
              note: "Not run: it would use values the customer did not write. Ask the customer for them in their own words.",
            }
          : { status: call.status, error: call.error };
  return neutralizeDirectiveTokens(
    screenUntrustedResult(payload, MAX_RESULT_CHARS),
  );
}
