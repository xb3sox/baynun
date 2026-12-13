import { ProtocolError } from "@modelcontextprotocol/client";

import { and, eq, inArray, sql } from "@workspace/db";
import {
  agentTool,
  toolInvocation,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import {
  executeHttpActionSandboxed,
  extractSecretNamesFromHttpConfig,
  httpActionTargetHost,
} from "./http-action";
import { withMcpClient } from "./mcp-client";
import {
  buildRuntimeArgsSchema,
  hostMatchesAllowlist,
  validateAllowedHostsList,
} from "./schema-builder";
import {
  decryptWorkspaceSecret,
  isIntegrationSecretName,
  redactSecretValues,
  redactSecretValuesDeep,
} from "./secrets-vault";

import type { SafeHttpDeps } from "../core/safe-http";
import type { McpToolConfig, SelectAgentTool } from "@workspace/db/schema";

const MCP_TOOL_NAME_REGEX = /^[a-zA-Z0-9._:/-]{1,128}$/;

export function validateMcpToolConfig(config: McpToolConfig): McpToolConfig {
  const normalizedHosts = validateAllowedHostsList(config.allowedHosts);

  if (!MCP_TOOL_NAME_REGEX.test(config.toolName.trim())) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_mcp_config",
      message: "MCP toolName contains unsupported characters or length",
    });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(config.serverUrl.trim());
  } catch {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_mcp_config",
      message: "MCP serverUrl must be a valid HTTPS URL",
    });
  }

  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.username ||
    parsedUrl.password
  ) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_mcp_config",
      message: "MCP serverUrl must use HTTPS without embedded credentials",
    });
  }

  if (!hostMatchesAllowlist(parsedUrl.hostname, normalizedHosts)) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "ssrf.host_not_allowlisted",
      message: `MCP serverUrl host "${parsedUrl.hostname}" is not in allowedHosts`,
    });
  }

  return {
    ...config,
    serverUrl: parsedUrl.toString(),
    toolName: config.toolName.trim(),
    allowedHosts: normalizedHosts,
  };
}

/** The single host a tool's request goes to (static per config). */
function toolTargetHost(config: SelectAgentTool["config"]): string {
  if (config.kind === "http_action") {
    return httpActionTargetHost(config.urlTemplate);
  }
  try {
    return new URL(config.serverUrl).hostname;
  } catch {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_mcp_config",
      message: "MCP serverUrl must be a valid HTTPS URL",
    });
  }
}

/**
 * Issue #410: a secret is only injected into requests to hosts an
 * owner bound to it. No bound hosts means it is never injected.
 */
function assertSecretAllowedForHost(
  secret: { name: string; allowedHosts: string[] },
  host: string,
): void {
  if (!hostMatchesAllowlist(host, secret.allowedHosts)) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "tool.secret_host_not_allowed",
      message: `Secret "${secret.name}" is not allowed for host "${host}"; a workspace owner must add this host to the secret`,
    });
  }
}

export async function resolveToolSecrets(
  workspaceId: string,
  tool: Pick<SelectAgentTool, "config">,
): Promise<{
  primarySecretValue?: string;
  secretMap: Map<string, string>;
  secretsToRedact: string[];
}> {
  const secretMap = new Map<string, string>();
  const secretsToRedact: string[] = [];
  let primarySecretValue: string | undefined;

  const secretId = tool.config.secretId;
  const headerSecretNames =
    tool.config.kind === "http_action"
      ? extractSecretNamesFromHttpConfig(tool.config)
      : [];

  const targetHost =
    secretId || headerSecretNames.length > 0 ? toolTargetHost(tool.config) : "";

  if (secretId) {
    const [row] = await db
      .select()
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.id, secretId),
          eq(workspaceSecret.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    // Integration credentials (e.g. the Shopify Admin token) are never handed
    // to generic tools, which could send them to any allowlisted host.
    if (!row || isIntegrationSecretName(row.name)) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "tool.missing_secret",
        message: "Configured workspace secret was not found in this workspace",
      });
    }
    assertSecretAllowedForHost(row, targetHost);
    const plaintext = decryptWorkspaceSecret(
      row.workspaceId,
      row.name,
      row.encryptedValue,
    );
    primarySecretValue = plaintext;
    secretMap.set(row.name, plaintext);
    secretsToRedact.push(plaintext);
  }

  if (headerSecretNames.length > 0) {
    const rows = await db
      .select()
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, workspaceId),
          inArray(workspaceSecret.name, headerSecretNames),
        ),
      );
    for (const row of rows) {
      // Defense in depth: integration-owned rows never reach generic tools.
      if (isIntegrationSecretName(row.name)) {
        continue;
      }
      assertSecretAllowedForHost(row, targetHost);
      if (!secretMap.has(row.name)) {
        const plaintext = decryptWorkspaceSecret(
          row.workspaceId,
          row.name,
          row.encryptedValue,
        );
        secretMap.set(row.name, plaintext);
        secretsToRedact.push(plaintext);
      }
    }
  }

  return { primarySecretValue, secretMap, secretsToRedact };
}

export async function executeMcpToolSandboxed(
  input: {
    config: McpToolConfig;
    args: Record<string, unknown>;
    primarySecretValue?: string;
    secretsToRedact: string[];
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<{ status: number; result: unknown }> {
  const timeoutMs = Math.min(
    Math.max(input.config.timeoutMs ?? 8000, 1000),
    15_000,
  );
  const maxBytes = Math.min(
    Math.max(input.config.maxResponseBytes ?? 65_536, 1024),
    262_144,
  );

  const result = await withMcpClient(
    {
      serverUrl: input.config.serverUrl,
      allowedHosts: input.config.allowedHosts,
      timeoutMs,
      maxBytes,
      primarySecretValue: input.primarySecretValue,
      secretsToRedact: input.secretsToRedact,
    },
    async (client, requestOptions) => {
      try {
        return await client.callTool(
          { name: input.config.toolName, arguments: input.args },
          requestOptions(),
        );
      } catch (error) {
        if (error instanceof ProtocolError) {
          throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
            code: "mcp.tool_execution_error",
            message: redactSecretValues(
              error.message,
              input.secretsToRedact,
            ).slice(0, 300),
          });
        }
        throw error;
      }
    },
    deps,
  );

  // The SDK only resolves on a 2xx answer.
  return {
    status: 200,
    result: redactSecretValuesDeep(result, input.secretsToRedact),
  };
}

async function runToolInSandbox(
  tool: SelectAgentTool,
  args: Record<string, unknown>,
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
): Promise<{
  status: "executed" | "failed";
  outputResult: Record<string, unknown> | null;
  errorMessage: string | null;
  durationMs: number;
  secretsToRedact: string[];
  thrownError?: unknown;
}> {
  const start = Date.now();
  let secretsToRedact: string[] = [];

  try {
    const resolved = await resolveToolSecrets(tool.workspaceId, tool);
    secretsToRedact = resolved.secretsToRedact;

    if (tool.config.kind === "mcp") {
      const mcpOut = await executeMcpToolSandboxed(
        {
          config: tool.config,
          args,
          primarySecretValue: resolved.primarySecretValue,
          secretsToRedact,
        },
        deps,
      );
      return {
        status: "executed",
        outputResult: {
          kind: "mcp",
          httpStatus: mcpOut.status,
          result: mcpOut.result,
        },
        errorMessage: null,
        durationMs: Math.max(1, Date.now() - start),
        secretsToRedact,
      };
    }

    const httpOut = await executeHttpActionSandboxed(
      {
        config: tool.config,
        args,
        secretMap: resolved.secretMap,
        primarySecretValue: resolved.primarySecretValue,
        secretsToRedact,
      },
      deps,
    );
    return {
      status: "executed",
      outputResult: {
        kind: "http_action",
        httpStatus: httpOut.status,
        contentType: httpOut.contentType,
        body: httpOut.body,
      },
      errorMessage: null,
      durationMs: Math.max(1, Date.now() - start),
      secretsToRedact,
    };
  } catch (error) {
    const rawMsg =
      error instanceof Error ? error.message : "Sandbox execution failed";
    return {
      status: "failed",
      outputResult: null,
      errorMessage: redactSecretValues(rawMsg, secretsToRedact).slice(0, 500),
      durationMs: Math.max(1, Date.now() - start),
      secretsToRedact,
      thrownError: error,
    };
  }
}

function rethrowSanitizedToolError(
  error: unknown,
  fallbackMessage: string | null,
  secretsToRedact: string[],
): never {
  if (error instanceof HttpException) {
    throw new HttpException(error.status, {
      code: error.code,
      message: redactSecretValues(error.message, secretsToRedact),
    });
  }
  throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
    code: "tool.execution_failed",
    message: redactSecretValues(
      fallbackMessage ?? "Tool execution failed",
      secretsToRedact,
    ),
  });
}

export async function invokeAgentTool(
  input: {
    workspaceId: string;
    agentId: string;
    toolId: string;
    args: Record<string, unknown>;
    conversationId?: string;
    requestedByUserId?: string;
  },
  deps: {
    safeHttpDeps?: SafeHttpDeps;
    /** The recorded `tool_invocation` id, also when the call then throws. */
    onRecorded?: (invocationId: string) => void;
  } = {},
) {
  const [tool] = await db
    .select()
    .from(agentTool)
    .where(
      and(
        eq(agentTool.id, input.toolId),
        eq(agentTool.workspaceId, input.workspaceId),
        eq(agentTool.agentId, input.agentId),
      ),
    )
    .limit(1);

  if (!tool) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Agent tool not found",
    });
  }

  if (!tool.enabled) {
    const blockedId = await db.transaction(async (tx) => {
      const [blockedInvocation] = await tx
        .insert(toolInvocation)
        .values({
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          toolId: tool.id,
          conversationId: input.conversationId ?? null,
          status: "blocked",
          riskLevel: tool.riskLevel,
          inputArgs: { blockedArgKeys: Object.keys(input.args).slice(0, 30) },
          errorMessage: "Tool is disabled or unapproved",
          requestedBy: input.requestedByUserId ?? null,
        })
        .returning();

      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: input.requestedByUserId ? "user" : "system",
          actorId: input.requestedByUserId ?? null,
          action: "tool.invocation_blocked",
          resourceType: "agent_tool",
          resourceId: tool.id,
          diff: {
            invocationId: blockedInvocation?.id,
            toolName: tool.name,
            reason: "tool_not_enabled",
          },
        },
        tx,
      );
      return blockedInvocation?.id;
    });
    if (blockedId) deps.onRecorded?.(blockedId);

    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "tool.not_enabled",
      message: "Tool is disabled or unapproved for execution",
    });
  }

  const runtimeSchema = buildRuntimeArgsSchema(tool.inputSchema);
  const validatedArgs = runtimeSchema.safeParse(input.args);
  if (!validatedArgs.success) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_arguments",
      message:
        validatedArgs.error.issues[0]?.message ?? "Invalid tool arguments",
    });
  }

  const needsApproval = tool.riskLevel === "mutation" || tool.requiresApproval;
  if (needsApproval) {
    const pendingInvocation = await db.transaction(async (tx) => {
      const [savedPending] = await tx
        .insert(toolInvocation)
        .values({
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          toolId: tool.id,
          conversationId: input.conversationId ?? null,
          status: "pending_approval",
          riskLevel: tool.riskLevel,
          inputArgs: validatedArgs.data,
          requestedBy: input.requestedByUserId ?? null,
        })
        .returning();

      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: input.requestedByUserId ? "user" : "system",
          actorId: input.requestedByUserId ?? null,
          action: "tool.approval_requested",
          resourceType: "tool_invocation",
          resourceId: savedPending?.id ?? tool.id,
          diff: {
            toolId: tool.id,
            toolName: tool.name,
            riskLevel: tool.riskLevel,
          },
        },
        tx,
      );

      return savedPending;
    });

    return {
      executed: false as const,
      status: "pending_approval" as const,
      invocation: pendingInvocation,
      result: null,
    };
  }

  const execOutcome = await runToolInSandbox(tool, validatedArgs.data, deps);
  const savedInvocation = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(toolInvocation)
      .values({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        toolId: tool.id,
        conversationId: input.conversationId ?? null,
        status: execOutcome.status,
        riskLevel: tool.riskLevel,
        inputArgs: validatedArgs.data,
        outputResult: execOutcome.outputResult,
        errorMessage: execOutcome.errorMessage,
        requestedBy: input.requestedByUserId ?? null,
        durationMs: execOutcome.durationMs,
        executedAt: new Date(),
      })
      .returning();

    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: input.requestedByUserId ? "user" : "system",
        actorId: input.requestedByUserId ?? null,
        action:
          execOutcome.status === "executed" ? "tool.executed" : "tool.failed",
        resourceType: "tool_invocation",
        resourceId: saved?.id ?? tool.id,
        diff: {
          toolId: tool.id,
          toolName: tool.name,
          durationMs: execOutcome.durationMs,
          status: execOutcome.status,
        },
      },
      tx,
    );

    return saved;
  });
  if (savedInvocation) deps.onRecorded?.(savedInvocation.id);

  if (execOutcome.thrownError) {
    rethrowSanitizedToolError(
      execOutcome.thrownError,
      execOutcome.errorMessage,
      execOutcome.secretsToRedact,
    );
  }

  return {
    executed: true as const,
    status: "executed" as const,
    invocation: savedInvocation,
    result: execOutcome.outputResult,
  };
}

export async function approveAndExecuteToolInvocation(
  input: {
    workspaceId: string;
    agentId: string;
    invocationId: string;
    approverUserId: string;
    reason?: string;
  },
  deps: { safeHttpDeps?: SafeHttpDeps } = {},
) {
  const prep = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(toolInvocation)
      .set({
        status: "approved",
        approvedBy: input.approverUserId,
        approvedAt: new Date(),
        decisionReason: input.reason ?? null,
      })
      .where(
        and(
          eq(toolInvocation.id, input.invocationId),
          eq(toolInvocation.workspaceId, input.workspaceId),
          eq(toolInvocation.agentId, input.agentId),
          eq(toolInvocation.status, "pending_approval"),
          // Issue #45: a requester never approves their own invocation.
          sql`${toolInvocation.requestedBy} IS DISTINCT FROM ${input.approverUserId}`,
          sql`EXISTS (
            SELECT 1 FROM ${agentTool}
            WHERE ${agentTool.id} = ${toolInvocation.toolId}
              AND ${agentTool.workspaceId} = ${input.workspaceId}
              AND ${agentTool.agentId} = ${input.agentId}
              AND ${agentTool.enabled} = true
          )`,
        ),
      )
      .returning();

    if (!claimed) {
      const [existing] = await tx
        .select({
          id: toolInvocation.id,
          status: toolInvocation.status,
          requestedBy: toolInvocation.requestedBy,
        })
        .from(toolInvocation)
        .where(
          and(
            eq(toolInvocation.id, input.invocationId),
            eq(toolInvocation.workspaceId, input.workspaceId),
            eq(toolInvocation.agentId, input.agentId),
          ),
        )
        .limit(1);

      if (!existing) {
        return { kind: "not_found" as const };
      }

      if (existing.status !== "pending_approval") {
        return {
          kind: "already_decided" as const,
          status: existing.status,
        };
      }

      if (existing.requestedBy === input.approverUserId) {
        return { kind: "self_approval" as const };
      }

      await tx
        .update(toolInvocation)
        .set({
          status: "blocked",
          errorMessage: "Tool was disabled or removed before execution",
        })
        .where(
          and(
            eq(toolInvocation.id, existing.id),
            eq(toolInvocation.workspaceId, input.workspaceId),
            eq(toolInvocation.status, "pending_approval"),
          ),
        );

      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: "user",
          actorId: input.approverUserId,
          action: "tool.invocation_blocked",
          resourceType: "tool_invocation",
          resourceId: existing.id,
          diff: { reason: "disabled_before_execution" },
        },
        tx,
      );

      return { kind: "disabled" as const };
    }

    const [tool] = await tx
      .select()
      .from(agentTool)
      .where(
        and(
          eq(agentTool.id, claimed.toolId),
          eq(agentTool.workspaceId, input.workspaceId),
          eq(agentTool.agentId, input.agentId),
        ),
      )
      .limit(1);

    if (!tool || !tool.enabled) {
      await tx
        .update(toolInvocation)
        .set({
          status: "blocked",
          errorMessage: "Tool was disabled or removed before execution",
        })
        .where(
          and(
            eq(toolInvocation.id, claimed.id),
            eq(toolInvocation.workspaceId, input.workspaceId),
          ),
        );

      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: "user",
          actorId: input.approverUserId,
          action: "tool.invocation_blocked",
          resourceType: "tool_invocation",
          resourceId: claimed.id,
          diff: {
            toolId: claimed.toolId,
            reason: "disabled_before_execution",
          },
        },
        tx,
      );

      return { kind: "disabled" as const };
    }

    const revalidated = buildRuntimeArgsSchema(tool.inputSchema).safeParse(
      claimed.inputArgs,
    );
    if (!revalidated.success) {
      const errMsg =
        revalidated.error.issues[0]?.message ??
        "Tool arguments no longer satisfy the current tool schema";

      await tx
        .update(toolInvocation)
        .set({
          status: "failed",
          errorMessage: errMsg,
          executedAt: new Date(),
        })
        .where(
          and(
            eq(toolInvocation.id, claimed.id),
            eq(toolInvocation.workspaceId, input.workspaceId),
          ),
        );

      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: "user",
          actorId: input.approverUserId,
          action: "tool.failed",
          resourceType: "tool_invocation",
          resourceId: claimed.id,
          diff: {
            toolId: tool.id,
            toolName: tool.name,
            reason: "schema_revalidation_failed",
          },
        },
        tx,
      );

      return { kind: "invalid_args" as const, errorMessage: errMsg };
    }

    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.approverUserId,
        action: "tool.invocation_approved",
        resourceType: "tool_invocation",
        resourceId: claimed.id,
        diff: {
          toolId: tool.id,
          toolName: tool.name,
          reason: input.reason ?? null,
        },
      },
      tx,
    );

    return {
      kind: "ready" as const,
      claimed,
      tool,
      args: revalidated.data,
    };
  });

  if (prep.kind === "not_found") {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Tool invocation not found",
    });
  }

  if (prep.kind === "already_decided") {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "tool.invocation_already_decided",
      message: `Tool invocation has already been processed (status: ${prep.status})`,
    });
  }

  if (prep.kind === "self_approval") {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "tool.self_approval_forbidden",
      message: "A requester cannot approve their own tool invocation",
    });
  }

  if (prep.kind === "disabled") {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "tool.not_enabled",
      message: "Tool is disabled and cannot be executed",
    });
  }

  if (prep.kind === "invalid_args") {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "tool.invalid_arguments",
      message: prep.errorMessage,
    });
  }

  const execOutcome = await runToolInSandbox(prep.tool, prep.args, deps);

  const updatedInvocation = await db.transaction(async (tx) => {
    const [savedUpdated] = await tx
      .update(toolInvocation)
      .set({
        status: execOutcome.status,
        outputResult: execOutcome.outputResult,
        errorMessage: execOutcome.errorMessage,
        durationMs: execOutcome.durationMs,
        executedAt: new Date(),
      })
      .where(
        and(
          eq(toolInvocation.id, prep.claimed.id),
          eq(toolInvocation.workspaceId, input.workspaceId),
        ),
      )
      .returning();

    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.approverUserId,
        action:
          execOutcome.status === "executed" ? "tool.executed" : "tool.failed",
        resourceType: "tool_invocation",
        resourceId: prep.claimed.id,
        diff: {
          toolId: prep.tool.id,
          toolName: prep.tool.name,
          durationMs: execOutcome.durationMs,
          status: execOutcome.status,
        },
      },
      tx,
    );

    return savedUpdated;
  });

  if (execOutcome.thrownError) {
    rethrowSanitizedToolError(
      execOutcome.thrownError,
      execOutcome.errorMessage,
      execOutcome.secretsToRedact,
    );
  }

  return {
    invocation: updatedInvocation,
    result: execOutcome.outputResult,
  };
}

export async function rejectToolInvocation(input: {
  workspaceId: string;
  agentId: string;
  invocationId: string;
  approverUserId: string;
  reason?: string;
}) {
  const rejected = await db.transaction(async (tx) => {
    const [updatedRejected] = await tx
      .update(toolInvocation)
      .set({
        status: "rejected",
        approvedBy: input.approverUserId,
        approvedAt: new Date(),
        decisionReason: input.reason ?? null,
      })
      .where(
        and(
          eq(toolInvocation.id, input.invocationId),
          eq(toolInvocation.workspaceId, input.workspaceId),
          eq(toolInvocation.agentId, input.agentId),
          eq(toolInvocation.status, "pending_approval"),
        ),
      )
      .returning();

    if (!updatedRejected) {
      return null;
    }

    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.approverUserId,
        action: "tool.invocation_rejected",
        resourceType: "tool_invocation",
        resourceId: updatedRejected.id,
        diff: {
          toolId: updatedRejected.toolId,
          reason: input.reason ?? null,
        },
      },
      tx,
    );

    return updatedRejected;
  });

  if (!rejected) {
    const [existing] = await db
      .select({ id: toolInvocation.id, status: toolInvocation.status })
      .from(toolInvocation)
      .where(
        and(
          eq(toolInvocation.id, input.invocationId),
          eq(toolInvocation.workspaceId, input.workspaceId),
          eq(toolInvocation.agentId, input.agentId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Tool invocation not found",
      });
    }

    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "tool.invocation_already_decided",
      message: `Tool invocation has already been processed (status: ${existing.status})`,
    });
  }

  return { invocation: rejected };
}
