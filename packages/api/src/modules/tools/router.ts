import { Hono } from "hono";
import { domainToUnicode } from "node:url";
import * as z from "zod";

import { and, desc, eq, inArray } from "@workspace/db";
import {
  agent,
  agentTool,
  conversation,
  toolInvocation,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceMembership,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { getWebLookupQuota } from "../billing/entitlements";
import { assertAgentInWorkspace } from "../chat/service";
import {
  approveAndExecuteToolInvocation,
  invokeAgentTool,
  rejectToolInvocation,
  resolveToolSecrets,
  validateMcpToolConfig,
} from "./executor";
import {
  extractSecretNamesFromHttpConfig,
  validateHttpActionConfig,
} from "./http-action";
import {
  listMcpServerTools,
  selectAllowlistedMcpTools,
  toMcpToolRegistration,
} from "./mcp-registry";
import {
  toolParameterSchemaZod,
  validateAllowedHostsList,
} from "./schema-builder";
import {
  encryptWorkspaceSecret,
  isIntegrationSecretName,
} from "./secrets-vault";
import {
  createDefaultWebSearchProvider,
  normalizeWebSearchDomains,
  WEB_SEARCH_MAX_DOMAINS,
} from "./web-search";

import type {
  AgentToolConfig,
  ToolParameterSchema,
} from "@workspace/db/schema";
import type { Context, Next } from "hono";

const SECRET_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const TOOL_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/;

const webSearchSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Hosts (subdomains included); empty: any public site. */
  domains: z
    .array(z.string().trim().min(1).max(253))
    .max(WEB_SEARCH_MAX_DOMAINS),
});

/**
 * The agent's web search settings, whether the server has a backend, and
 * the month's usage. Sites are stored as ASCII (punycode) and shown in their
 * own script (an Arabic domain reads in Arabic); either form can be saved.
 */
async function readWebSearchSettings(workspaceId: string, agentId: string) {
  const [[row], quota] = await Promise.all([
    db
      .select({
        enabled: agent.webSearchEnabled,
        domains: agent.webSearchDomains,
      })
      .from(agent)
      .where(and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)))
      .limit(1),
    getWebLookupQuota(workspaceId),
  ]);
  if (!row) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Agent not found",
    });
  }
  return {
    enabled: row.enabled,
    domains: row.domains.map((domain) => domainToUnicode(domain) || domain),
    available: createDefaultWebSearchProvider() !== null,
    quota: { used: quota.used, limit: quota.limit },
  };
}

const createSecretSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(
      SECRET_NAME_REGEX,
      "Secret name must be UPPER_SNAKE_CASE (2-64 chars, e.g. CRM_API_KEY)",
    ),
  value: z
    .string()
    .min(8)
    .max(4096)
    .refine(
      (val) => !/[\r\n\0]/.test(val),
      "Secret value cannot contain newline or null control characters",
    ),
  allowedHosts: z.array(z.string().trim().min(1).max(253)).max(20).default([]),
});

const updateSecretHostsSchema = z.object({
  allowedHosts: z.array(z.string().trim().min(1).max(253)).max(20),
});

const rotateSecretSchema = z.object({
  value: z
    .string()
    .min(8)
    .max(4096)
    .refine(
      (val) => !/[\r\n\0]/.test(val),
      "Secret value cannot contain newline or null control characters",
    ),
});

const mcpToolConfigSchema = z.object({
  kind: z.literal("mcp"),
  serverUrl: z.string().trim().url().max(2048),
  toolName: z.string().trim().min(1).max(128),
  allowedHosts: z.array(z.string().trim().min(1).max(253)).min(1).max(20),
  timeoutMs: z.number().int().min(1000).max(15_000).optional(),
  maxResponseBytes: z.number().int().min(1024).max(262_144).optional(),
  secretId: z.string().min(1).max(128).optional(),
  responseSchema: toolParameterSchemaZod.optional(),
});

const httpActionToolConfigSchema = z.object({
  kind: z.literal("http_action"),
  method: z.enum(["GET", "POST", "PUT", "PATCH"]),
  urlTemplate: z.string().trim().min(1).max(2048),
  allowedHosts: z.array(z.string().trim().min(1).max(253)).min(1).max(20),
  headers: z
    .record(z.string().min(1).max(128), z.string().max(2048))
    .optional(),
  bodyTemplate: z.record(z.string(), z.unknown()).optional(),
  timeoutMs: z.number().int().min(1000).max(15_000).optional(),
  maxResponseBytes: z.number().int().min(1024).max(262_144).optional(),
  secretId: z.string().min(1).max(128).optional(),
  responseSchema: toolParameterSchemaZod.optional(),
});

const registerMcpServerSchema = z.object({
  serverUrl: z.string().trim().url().max(2048),
  allowedHosts: z.array(z.string().trim().min(1).max(253)).min(1).max(20),
  allowedTools: z
    .array(z.string().trim().min(1).max(128))
    .min(1)
    .max(50)
    .refine(
      (names) => new Set(names).size === names.length,
      "allowedTools must not contain duplicates",
    ),
  timeoutMs: z.number().int().min(1000).max(15_000).optional(),
  maxResponseBytes: z.number().int().min(1024).max(262_144).optional(),
  secretId: z.string().min(1).max(128).optional(),
});

const toolConfigSchema = z.discriminatedUnion("kind", [
  mcpToolConfigSchema,
  httpActionToolConfigSchema,
]);

const createToolSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(TOOL_NAME_REGEX, "Tool name must be 2-64 lowercase characters"),
  displayName: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(500),
  riskLevel: z.enum(["read", "mutation"]).default("read"),
  requiresApproval: z.boolean().default(true),
  enabled: z.boolean().default(false),
  inputSchema: toolParameterSchemaZod,
  config: toolConfigSchema,
});

const updateToolSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  riskLevel: z.enum(["read", "mutation"]).optional(),
  requiresApproval: z.boolean().optional(),
  enabled: z.boolean().optional(),
  inputSchema: toolParameterSchemaZod.optional(),
  config: toolConfigSchema.optional(),
});

const MAX_INVOKE_ARGS_BYTES = 32_768;

const invokeToolSchema = z.object({
  args: z
    .record(z.string().max(128), z.unknown())
    .default({})
    .refine((obj) => Object.keys(obj).length <= 30, "At most 30 argument keys")
    .refine((obj) => {
      try {
        return (
          Buffer.byteLength(JSON.stringify(obj), "utf8") <=
          MAX_INVOKE_ARGS_BYTES
        );
      } catch {
        return false;
      }
    }, "Tool arguments exceed maximum permitted payload size"),
  conversationId: z.string().min(1).max(128).optional(),
});

const decisionSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const invocationStatusQuerySchema = z.object({
  status: z
    .enum([
      "pending_approval",
      "approved",
      "rejected",
      "executed",
      "failed",
      "blocked",
    ])
    .optional(),
  /** Only calls of this tool kind, filtered before the row limit (#411). */
  kind: z.enum(["mcp", "http_action"]).optional(),
});

function validateToolConfig(
  config: AgentToolConfig,
  inputSchema: ToolParameterSchema,
): AgentToolConfig {
  if (config.kind === "mcp") {
    return validateMcpToolConfig(config);
  }
  return validateHttpActionConfig(config, inputSchema);
}

async function assertWorkspaceSecretsExist(
  workspaceId: string,
  config: AgentToolConfig,
): Promise<void> {
  if (config.secretId) {
    const [secretRow] = await db
      .select({ id: workspaceSecret.id })
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.id, config.secretId),
          eq(workspaceSecret.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    if (!secretRow) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "tool.secret_not_found",
        message: "Referenced workspace secret was not found in this workspace",
      });
    }
  }

  if (config.kind === "http_action") {
    const secretNames = extractSecretNamesFromHttpConfig(config);
    if (secretNames.length > 0) {
      const rows = await db
        .select({ name: workspaceSecret.name })
        .from(workspaceSecret)
        .where(
          and(
            eq(workspaceSecret.workspaceId, workspaceId),
            inArray(workspaceSecret.name, secretNames),
          ),
        );
      if (rows.length !== secretNames.length) {
        const foundNames = new Set(rows.map((r) => r.name));
        const missing = secretNames.filter((n) => !foundNames.has(n));
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "tool.secret_not_found",
          message: `Referenced workspace secrets not found: ${missing.join(", ")}`,
        });
      }
    }
  }
}

/** Issue #410: an empty list is allowed and means "inject nowhere". */
function normalizeSecretHosts(hosts: string[]): string[] {
  return hosts.length === 0 ? [] : validateAllowedHostsList(hosts);
}

/**
 * Issue #410: creating a secret or changing where it may be sent is
 * owner-only: `agent:["tools"]` (owner-only in the default roles) plus
 * `organization:["update"]`, so a custom role holding only
 * `agent:["tools"]` cannot rebind a secret.
 */
const enforceSecretAdmin = (c: Context, next: Next) =>
  enforceOrganizationPermission({
    organizationId: c.req.param("id"),
    permissions: { agent: ["tools"], organization: ["update"] },
  })(c, next);

function assertUserManagedSecret(name: string): void {
  if (isIntegrationSecretName(name)) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "secrets.integration_managed",
      message:
        "This secret is managed by an integration; disconnect the integration instead",
    });
  }
}

export const secretsRouter = new Hono()
  .use(enforceAuth)
  .get(
    "/",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const secrets = await db
        .select({
          id: workspaceSecret.id,
          name: workspaceSecret.name,
          allowedHosts: workspaceSecret.allowedHosts,
          keyVersion: workspaceSecret.keyVersion,
          createdAt: workspaceSecret.createdAt,
          updatedAt: workspaceSecret.updatedAt,
        })
        .from(workspaceSecret)
        .where(eq(workspaceSecret.workspaceId, workspaceId))
        .orderBy(desc(workspaceSecret.createdAt));

      return c.json({ secrets });
    },
  )
  .post(
    "/",
    enforceSecretAdmin,
    validate("json", createSecretSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      const [existing] = await db
        .select({ id: workspaceSecret.id })
        .from(workspaceSecret)
        .where(
          and(
            eq(workspaceSecret.workspaceId, workspaceId),
            eq(workspaceSecret.name, body.name),
          ),
        )
        .limit(1);

      if (existing) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "secrets.name_conflict",
          message: `A secret named "${body.name}" already exists in this workspace`,
        });
      }

      const allowedHosts = normalizeSecretHosts(body.allowedHosts);
      const encryptedValue = encryptWorkspaceSecret(
        workspaceId,
        body.name,
        body.value,
      );

      const created = await db.transaction(async (tx) => {
        const [savedSecret] = await tx
          .insert(workspaceSecret)
          .values({
            workspaceId,
            name: body.name,
            encryptedValue,
            allowedHosts,
            keyVersion: 1,
            createdBy: userId,
          })
          .returning({
            id: workspaceSecret.id,
            name: workspaceSecret.name,
            allowedHosts: workspaceSecret.allowedHosts,
            keyVersion: workspaceSecret.keyVersion,
            createdAt: workspaceSecret.createdAt,
            updatedAt: workspaceSecret.updatedAt,
          });

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "workspace_secret.created",
            resourceType: "workspace_secret",
            resourceId: savedSecret?.id ?? body.name,
            ...extractRequestAuditMeta(c),
            diff: { name: body.name, keyVersion: 1, allowedHosts },
          },
          tx,
        );

        return savedSecret;
      });

      return c.json({ secret: created }, 201);
    },
  )
  .put(
    "/:secretId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", rotateSecretSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const secretId = c.req.param("secretId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      const [existing] = await db
        .select()
        .from(workspaceSecret)
        .where(
          and(
            eq(workspaceSecret.id, secretId),
            eq(workspaceSecret.workspaceId, workspaceId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Workspace secret not found",
        });
      }
      assertUserManagedSecret(existing.name);

      const nextVersion = existing.keyVersion + 1;
      const encryptedValue = encryptWorkspaceSecret(
        workspaceId,
        existing.name,
        body.value,
      );

      const updated = await db.transaction(async (tx) => {
        const [savedSecret] = await tx
          .update(workspaceSecret)
          .set({
            encryptedValue,
            keyVersion: nextVersion,
          })
          .where(
            and(
              eq(workspaceSecret.id, existing.id),
              eq(workspaceSecret.workspaceId, workspaceId),
            ),
          )
          .returning({
            id: workspaceSecret.id,
            name: workspaceSecret.name,
            allowedHosts: workspaceSecret.allowedHosts,
            keyVersion: workspaceSecret.keyVersion,
            createdAt: workspaceSecret.createdAt,
            updatedAt: workspaceSecret.updatedAt,
          });

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "workspace_secret.rotated",
            resourceType: "workspace_secret",
            resourceId: existing.id,
            ...extractRequestAuditMeta(c),
            diff: { name: existing.name, keyVersion: nextVersion },
          },
          tx,
        );

        return savedSecret;
      });

      return c.json({ secret: updated });
    },
  )
  .patch(
    "/:secretId",
    enforceSecretAdmin,
    validate("json", updateSecretHostsSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const secretId = c.req.param("secretId") ?? "";
      const userId = c.var.user.id;
      const allowedHosts = normalizeSecretHosts(
        c.req.valid("json").allowedHosts,
      );

      const [existing] = await db
        .select({ id: workspaceSecret.id, name: workspaceSecret.name })
        .from(workspaceSecret)
        .where(
          and(
            eq(workspaceSecret.id, secretId),
            eq(workspaceSecret.workspaceId, workspaceId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Workspace secret not found",
        });
      }
      assertUserManagedSecret(existing.name);

      const updated = await db.transaction(async (tx) => {
        const [savedSecret] = await tx
          .update(workspaceSecret)
          .set({ allowedHosts })
          .where(
            and(
              eq(workspaceSecret.id, existing.id),
              eq(workspaceSecret.workspaceId, workspaceId),
            ),
          )
          .returning({
            id: workspaceSecret.id,
            name: workspaceSecret.name,
            allowedHosts: workspaceSecret.allowedHosts,
            keyVersion: workspaceSecret.keyVersion,
            createdAt: workspaceSecret.createdAt,
            updatedAt: workspaceSecret.updatedAt,
          });

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "workspace_secret.hosts_updated",
            resourceType: "workspace_secret",
            resourceId: existing.id,
            ...extractRequestAuditMeta(c),
            diff: { name: existing.name, allowedHosts },
          },
          tx,
        );

        return savedSecret;
      });

      return c.json({ secret: updated });
    },
  )
  .delete(
    "/:secretId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const secretId = c.req.param("secretId") ?? "";
      const userId = c.var.user.id;

      const [target] = await db
        .select({ name: workspaceSecret.name })
        .from(workspaceSecret)
        .where(
          and(
            eq(workspaceSecret.id, secretId),
            eq(workspaceSecret.workspaceId, workspaceId),
          ),
        )
        .limit(1);
      if (target) {
        assertUserManagedSecret(target.name);
      }

      const deleted = await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(workspaceSecret)
          .where(
            and(
              eq(workspaceSecret.id, secretId),
              eq(workspaceSecret.workspaceId, workspaceId),
            ),
          )
          .returning({
            id: workspaceSecret.id,
            name: workspaceSecret.name,
          });

        if (!removed) {
          throw new HttpException(HttpStatusCode.NOT_FOUND, {
            code: "error.not_found",
            message: "Workspace secret not found",
          });
        }

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "workspace_secret.deleted",
            resourceType: "workspace_secret",
            resourceId: removed.id,
            ...extractRequestAuditMeta(c),
            diff: { name: removed.name },
          },
          tx,
        );

        return removed;
      });

      return c.json({ deleted: true, id: deleted.id });
    },
  );

export const toolsRouter = new Hono()
  .use(enforceAuth)
  .get(
    "/",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      const tools = await db
        .select()
        .from(agentTool)
        .where(
          and(
            eq(agentTool.workspaceId, workspaceId),
            eq(agentTool.agentId, agentId),
          ),
        )
        .orderBy(desc(agentTool.createdAt));

      return c.json({ tools });
    },
  )
  // Web search (issue #509): a built-in tool, so it lives with the actions.
  .get(
    "/web-search",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);
      return c.json(await readWebSearchSettings(workspaceId, agentId));
    },
  )
  .put(
    "/web-search",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", webSearchSettingsSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const body = c.req.valid("json");
      await assertAgentInWorkspace(workspaceId, agentId);

      const normalized = normalizeWebSearchDomains(body.domains);
      if (!normalized.ok) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "web.invalid_domain",
          message: `Not a public domain name: ${normalized.invalid}`,
        });
      }

      await db.transaction(async (tx) => {
        await tx
          .update(agent)
          .set({
            webSearchEnabled: body.enabled,
            webSearchDomains: normalized.domains,
          })
          .where(
            and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)),
          );
        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: c.var.user.id,
            action: "agent.web_search_updated",
            resourceType: "agent",
            resourceId: agentId,
            ...extractRequestAuditMeta(c),
            diff: { enabled: body.enabled, domains: normalized.domains },
          },
          tx,
        );
      });

      return c.json(await readWebSearchSettings(workspaceId, agentId));
    },
  )
  .post(
    "/",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", createToolSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);

      const [existing] = await db
        .select({ id: agentTool.id })
        .from(agentTool)
        .where(
          and(
            eq(agentTool.workspaceId, workspaceId),
            eq(agentTool.agentId, agentId),
            eq(agentTool.name, body.name),
          ),
        )
        .limit(1);

      if (existing) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "tool.name_conflict",
          message: `Tool "${body.name}" already exists on this agent`,
        });
      }

      const validatedConfig = validateToolConfig(body.config, body.inputSchema);
      await assertWorkspaceSecretsExist(workspaceId, validatedConfig);

      const effectiveRequiresApproval =
        body.riskLevel === "mutation" ? true : body.requiresApproval;

      const created = await db.transaction(async (tx) => {
        const [savedTool] = await tx
          .insert(agentTool)
          .values({
            workspaceId,
            agentId,
            name: body.name,
            displayName: body.displayName,
            description: body.description,
            kind: validatedConfig.kind,
            riskLevel: body.riskLevel,
            requiresApproval: effectiveRequiresApproval,
            enabled: body.enabled,
            inputSchema: body.inputSchema,
            config: validatedConfig,
            createdBy: userId,
          })
          .returning();

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "tool.created",
            resourceType: "agent_tool",
            resourceId: savedTool?.id ?? body.name,
            ...extractRequestAuditMeta(c),
            diff: {
              agentId,
              name: body.name,
              kind: validatedConfig.kind,
              riskLevel: body.riskLevel,
              enabled: body.enabled,
              requiresApproval: effectiveRequiresApproval,
            },
          },
          tx,
        );

        return savedTool;
      });

      return c.json({ tool: created }, 201);
    },
  )
  .post(
    "/mcp/register",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", registerMcpServerSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);

      const baseConfig = validateMcpToolConfig({
        kind: "mcp",
        serverUrl: body.serverUrl,
        toolName: body.allowedTools[0] ?? "",
        allowedHosts: body.allowedHosts,
        timeoutMs: body.timeoutMs,
        maxResponseBytes: body.maxResponseBytes,
        secretId: body.secretId,
      });
      await assertWorkspaceSecretsExist(workspaceId, baseConfig);

      const { primarySecretValue, secretsToRedact } = await resolveToolSecrets(
        workspaceId,
        { config: baseConfig },
      );
      const serverTools = await listMcpServerTools({
        config: baseConfig,
        primarySecretValue,
        secretsToRedact,
      });
      const registrations = selectAllowlistedMcpTools(
        serverTools,
        body.allowedTools,
      ).map((tool) => {
        const registration = toMcpToolRegistration(tool);
        return {
          registration,
          config: validateMcpToolConfig({
            ...baseConfig,
            toolName: registration.toolName,
          }),
        };
      });

      const names = registrations.map(({ registration }) => registration.name);
      if (new Set(names).size !== names.length) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "tool.name_conflict",
          message: "Allowlisted MCP tools map to duplicate agent tool names",
        });
      }
      const existing = await db
        .select({ name: agentTool.name })
        .from(agentTool)
        .where(
          and(
            eq(agentTool.workspaceId, workspaceId),
            eq(agentTool.agentId, agentId),
            inArray(agentTool.name, names),
          ),
        );
      if (existing.length > 0) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "tool.name_conflict",
          message: `Tools already exist on this agent: ${existing.map((row) => row.name).join(", ")}`,
        });
      }

      const created = await db.transaction(async (tx) => {
        const savedTools = await tx
          .insert(agentTool)
          .values(
            registrations.map(({ registration, config }) => ({
              workspaceId,
              agentId,
              name: registration.name,
              displayName: registration.displayName,
              description: registration.description,
              kind: "mcp" as const,
              riskLevel: registration.riskLevel,
              requiresApproval: true,
              enabled: false,
              inputSchema: registration.inputSchema,
              config,
              createdBy: userId,
            })),
          )
          .returning();

        for (const savedTool of savedTools) {
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action: "tool.created",
              resourceType: "agent_tool",
              resourceId: savedTool.id,
              ...extractRequestAuditMeta(c),
              diff: {
                agentId,
                name: savedTool.name,
                kind: "mcp",
                riskLevel: savedTool.riskLevel,
                enabled: false,
                requiresApproval: true,
                serverHost: new URL(baseConfig.serverUrl).hostname,
              },
            },
            tx,
          );
        }

        return savedTools;
      });

      return c.json({ tools: created }, 201);
    },
  )
  .get(
    "/invocations",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    validate("query", invocationStatusQuerySchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const { status, kind } = c.req.valid("query");

      await assertAgentInWorkspace(workspaceId, agentId);

      const conditions = [
        eq(toolInvocation.workspaceId, workspaceId),
        eq(toolInvocation.agentId, agentId),
      ];
      if (status) {
        conditions.push(eq(toolInvocation.status, status));
      }
      if (kind) {
        conditions.push(
          inArray(
            toolInvocation.toolId,
            db
              .select({ id: agentTool.id })
              .from(agentTool)
              .where(
                and(
                  eq(agentTool.workspaceId, workspaceId),
                  eq(agentTool.agentId, agentId),
                  eq(agentTool.kind, kind),
                ),
              ),
          ),
        );
      }

      const invocations = await db
        .select()
        .from(toolInvocation)
        .where(and(...conditions))
        .orderBy(desc(toolInvocation.createdAt))
        .limit(100);

      return c.json({ invocations });
    },
  )
  .post(
    "/invocations/:invocationId/approve",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", decisionSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const invocationId = c.req.param("invocationId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);

      const outcome = await approveAndExecuteToolInvocation({
        workspaceId,
        agentId,
        invocationId,
        approverUserId: userId,
        reason: body.reason,
      });

      return c.json(outcome, 200);
    },
  )
  .post(
    "/invocations/:invocationId/reject",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", decisionSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const invocationId = c.req.param("invocationId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);

      const outcome = await rejectToolInvocation({
        workspaceId,
        agentId,
        invocationId,
        approverUserId: userId,
        reason: body.reason,
      });

      return c.json(outcome, 200);
    },
  )
  .patch(
    "/:toolId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", updateToolSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const toolId = c.req.param("toolId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);

      const [existing] = await db
        .select()
        .from(agentTool)
        .where(
          and(
            eq(agentTool.id, toolId),
            eq(agentTool.workspaceId, workspaceId),
            eq(agentTool.agentId, agentId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Agent tool not found",
        });
      }

      const nextInputSchema = body.inputSchema ?? existing.inputSchema;
      const rawNextConfig = body.config ?? existing.config;
      const validatedConfig = validateToolConfig(
        rawNextConfig,
        nextInputSchema,
      );
      await assertWorkspaceSecretsExist(workspaceId, validatedConfig);

      const nextRiskLevel = body.riskLevel ?? existing.riskLevel;
      const nextRequiresApproval =
        nextRiskLevel === "mutation"
          ? true
          : (body.requiresApproval ?? existing.requiresApproval);

      const updated = await db.transaction(async (tx) => {
        const [savedTool] = await tx
          .update(agentTool)
          .set({
            displayName: body.displayName ?? existing.displayName,
            description: body.description ?? existing.description,
            kind: validatedConfig.kind,
            riskLevel: nextRiskLevel,
            requiresApproval: nextRequiresApproval,
            enabled: body.enabled ?? existing.enabled,
            inputSchema: nextInputSchema,
            config: validatedConfig,
          })
          .where(
            and(
              eq(agentTool.id, existing.id),
              eq(agentTool.workspaceId, workspaceId),
              eq(agentTool.agentId, agentId),
            ),
          )
          .returning();

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "tool.updated",
            resourceType: "agent_tool",
            resourceId: existing.id,
            ...extractRequestAuditMeta(c),
            diff: {
              agentId,
              name: existing.name,
              enabled: savedTool?.enabled,
              riskLevel: nextRiskLevel,
              requiresApproval: nextRequiresApproval,
            },
          },
          tx,
        );

        return savedTool;
      });

      return c.json({ tool: updated });
    },
  )
  .delete(
    "/:toolId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const toolId = c.req.param("toolId") ?? "";
      const userId = c.var.user.id;

      await assertAgentInWorkspace(workspaceId, agentId);

      const deleted = await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(agentTool)
          .where(
            and(
              eq(agentTool.id, toolId),
              eq(agentTool.workspaceId, workspaceId),
              eq(agentTool.agentId, agentId),
            ),
          )
          .returning({ id: agentTool.id, name: agentTool.name });

        if (!removed) {
          throw new HttpException(HttpStatusCode.NOT_FOUND, {
            code: "error.not_found",
            message: "Agent tool not found",
          });
        }

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "tool.deleted",
            resourceType: "agent_tool",
            resourceId: removed.id,
            ...extractRequestAuditMeta(c),
            diff: { agentId, name: removed.name },
          },
          tx,
        );

        return removed;
      });

      return c.json({ deleted: true, id: deleted.id });
    },
  )
  .post(
    "/:toolId/invoke",
    // Issue #45: running a tool (and so spending its secrets) needs the
    // same `agent:tools` permission as managing it.
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["tools"] },
      })(c, next),
    validate("json", invokeToolSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const toolId = c.req.param("toolId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertAgentInWorkspace(workspaceId, agentId);

      if (body.conversationId) {
        const [conv] = await db
          .select({ id: conversation.id })
          .from(conversation)
          .where(
            and(
              eq(conversation.id, body.conversationId),
              eq(conversation.workspaceId, workspaceId),
              eq(conversation.agentId, agentId),
            ),
          )
          .limit(1);

        if (!conv) {
          throw new HttpException(HttpStatusCode.NOT_FOUND, {
            code: "error.not_found",
            message: "Conversation not found",
          });
        }
      }

      const outcome = await invokeAgentTool({
        workspaceId,
        agentId,
        toolId,
        args: body.args,
        conversationId: body.conversationId,
        requestedByUserId: userId,
      });

      return c.json(outcome, outcome.executed ? 200 : 202);
    },
  );
