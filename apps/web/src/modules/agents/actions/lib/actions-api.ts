import * as z from "zod";

import { api } from "~/lib/api/client";

import { ApiError, toApiError } from "../../lib/api-error";

import type { ActionPayload } from "./action-draft";
import type { ActionPatch } from "./action-edit";

/** Typed calls to the agent's `/tools` and the workspace `/secrets` vault. Failures throw `ApiError`. */

// Every field the API holds is read, so an edit sends back what the form does not show.
const paramSchema = z.object({
  type: z.enum(["string", "number", "boolean", "enum"]),
  required: z.boolean().optional(),
  description: z.string().optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  enumValues: z.array(z.string()).optional(),
});

const paramsSchema = z.object({
  properties: z.record(z.string(), paramSchema),
});

export const actionSchema = z.object({
  id: z.string(),
  name: z.string(),
  displayName: z.string(),
  description: z.string(),
  kind: z.string(),
  riskLevel: z.enum(["read", "mutation"]),
  requiresApproval: z.boolean(),
  enabled: z.boolean(),
  inputSchema: paramsSchema,
  config: z.object({
    kind: z.string(),
    method: z.enum(["GET", "POST", "PUT", "PATCH"]).optional(),
    urlTemplate: z.string().optional(),
    allowedHosts: z.array(z.string()).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    bodyTemplate: z.record(z.string(), z.unknown()).optional(),
    timeoutMs: z.number().optional(),
    maxResponseBytes: z.number().optional(),
    secretId: z.string().optional(),
    responseSchema: paramsSchema.optional(),
  }),
  createdAt: z.string(),
});

export type AgentAction = z.infer<typeof actionSchema>;
export type ActionParam = z.infer<typeof paramSchema>;

export const invocationStatuses = [
  "pending_approval",
  "approved",
  "rejected",
  "executed",
  "failed",
  "blocked",
] as const;

export const invocationSchema = z.object({
  id: z.string(),
  toolId: z.string(),
  conversationId: z.string().nullable(),
  status: z.enum(invocationStatuses),
  riskLevel: z.enum(["read", "mutation"]),
  inputArgs: z.record(z.string(), z.unknown()),
  outputResult: z.record(z.string(), z.unknown()).nullable(),
  errorMessage: z.string().nullable(),
  durationMs: z.number().nullable(),
  createdAt: z.string(),
});

export type ActionInvocation = z.infer<typeof invocationSchema>;

export const secretSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Hosts the secret may be sent to (#410); empty means nowhere. */
  allowedHosts: z.array(z.string()).default([]),
  createdAt: z.string(),
});

export type VaultSecret = z.infer<typeof secretSchema>;

const invokeResultSchema = z.object({
  invocation: invocationSchema,
  result: z.unknown().nullable().optional(),
});

export type InvokeResult = z.infer<typeof invokeResultSchema>;

export const actionsKey = (orgId: string, agentId: string) =>
  ["agent-actions", orgId, agentId] as const;
export const invocationsKey = (orgId: string, agentId: string) =>
  ["agent-action-calls", orgId, agentId] as const;
export const secretsKey = (orgId: string) => ["vault-secrets", orgId] as const;

/** The agent's tools API, through the typed client (#97). */
const tools = () => api.organizations[":id"].agents[":agentId"].tools;

/** The workspace secrets vault, through the typed client (#97). */
const secrets = () => api.organizations[":id"].secrets;

/** The API refused for lack of permission (or membership). */
export function isForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

async function parse<T>(
  res: { ok: boolean; status: number; json: () => Promise<unknown> },
  schema: z.ZodType<T>,
): Promise<T> {
  if (!res.ok) throw await toApiError(res);
  return schema.parse(await res.json());
}

export async function fetchActions(orgId: string, agentId: string) {
  const data = await parse(
    await tools().$get({ param: { id: orgId, agentId } }),
    z.object({ tools: z.array(actionSchema) }),
  );
  return data.tools.filter((tool) => tool.kind === "http_action");
}

export async function createAction(
  orgId: string,
  agentId: string,
  payload: ActionPayload,
) {
  return parse(
    await tools().$post({ param: { id: orgId, agentId }, json: payload }),
    z.object({ tool: actionSchema }),
  );
}

export async function setActionEnabled(
  orgId: string,
  agentId: string,
  toolId: string,
  enabled: boolean,
) {
  return parse(
    await tools()[":toolId"].$patch({
      param: { id: orgId, agentId, toolId },
      json: { enabled },
    }),
    z.object({ tool: actionSchema }),
  );
}

/** Sends only what changed; the API keeps the rest. */
export async function updateAction(
  orgId: string,
  agentId: string,
  toolId: string,
  patch: ActionPatch,
) {
  return parse(
    await tools()[":toolId"].$patch({
      param: { id: orgId, agentId, toolId },
      json: patch,
    }),
    z.object({ tool: actionSchema }),
  );
}

export async function deleteAction(
  orgId: string,
  agentId: string,
  toolId: string,
) {
  return parse(
    await tools()[":toolId"].$delete({
      param: { id: orgId, agentId, toolId },
    }),
    z.object({ deleted: z.boolean() }),
  );
}

/** A write action comes back `pending_approval` until someone confirms it. */
export async function invokeAction(
  orgId: string,
  agentId: string,
  toolId: string,
  args: Record<string, unknown>,
) {
  return parse(
    await tools()[":toolId"].invoke.$post({
      param: { id: orgId, agentId, toolId },
      json: { args },
    }),
    invokeResultSchema,
  );
}

export async function decideInvocation(
  orgId: string,
  agentId: string,
  invocationId: string,
  decision: "approve" | "reject",
) {
  const invocation = tools().invocations[":invocationId"];
  const request = { param: { id: orgId, agentId, invocationId }, json: {} };
  return parse(
    await (decision === "approve"
      ? invocation.approve.$post(request)
      : invocation.reject.$post(request)),
    z.object({ invocation: invocationSchema, result: z.unknown().optional() }),
  );
}

/** HTTP action calls only, filtered by the API before its 100-row limit. */
export async function fetchInvocations(orgId: string, agentId: string) {
  const data = await parse(
    await tools().invocations.$get({
      param: { id: orgId, agentId },
      query: { kind: "http_action" },
    }),
    z.object({ invocations: z.array(invocationSchema) }),
  );
  return data.invocations;
}

export async function fetchSecrets(orgId: string) {
  const data = await parse(
    await secrets().$get({ param: { id: orgId } }),
    z.object({ secrets: z.array(secretSchema) }),
  );
  return data.secrets;
}

/** The value goes straight to the encrypted vault; it is never read back. */
export async function createSecret(
  orgId: string,
  name: string,
  value: string,
  allowedHosts: string[],
) {
  return parse(
    await secrets().$post({
      param: { id: orgId },
      json: { name, value, allowedHosts },
    }),
    z.object({ secret: secretSchema }),
  );
}

/** Owner-only: replaces the hosts a secret may be sent to. */
export async function updateSecretHosts(
  orgId: string,
  secretId: string,
  allowedHosts: string[],
) {
  return parse(
    await secrets()[":secretId"].$patch({
      param: { id: orgId, secretId },
      json: { allowedHosts },
    }),
    z.object({ secret: secretSchema }),
  );
}

/** A new value for the same key; the actions that use it keep working. */
export async function replaceSecret(
  orgId: string,
  secretId: string,
  value: string,
) {
  const res = await secrets()[":secretId"].$put({
    param: { id: orgId, secretId },
    json: { value },
  });
  if (!res.ok) throw await toApiError(res);
}

export async function deleteSecret(orgId: string, secretId: string) {
  const res = await secrets()[":secretId"].$delete({
    param: { id: orgId, secretId },
  });
  if (!res.ok) throw await toApiError(res);
}

/** The agent's web search (issue #509): settings, server support, month's usage. */
export const webSearchSchema = z.object({
  enabled: z.boolean(),
  /** Allowed sites (ASCII, subdomains included); empty: any public site. */
  domains: z.array(z.string()),
  /** The server has a search backend; off, the toggle does nothing. */
  available: z.boolean(),
  quota: z.object({ used: z.number(), limit: z.number() }),
});

export type WebSearchSettings = z.infer<typeof webSearchSchema>;

export const MAX_WEB_SEARCH_DOMAINS = 20;

export const webSearchKey = (orgId: string, agentId: string) =>
  ["agent-web-search", orgId, agentId] as const;

export async function fetchWebSearch(orgId: string, agentId: string) {
  const webSearch = tools()["web-search"];
  return parse(
    await webSearch.$get({ param: { id: orgId, agentId } }),
    webSearchSchema,
  );
}

export async function saveWebSearch(
  orgId: string,
  agentId: string,
  settings: { enabled: boolean; domains: string[] },
) {
  const webSearch = tools()["web-search"];
  return parse(
    await webSearch.$put({ param: { id: orgId, agentId }, json: settings }),
    webSearchSchema,
  );
}
