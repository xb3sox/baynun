import * as z from "zod";

import { ApiError, toApiError } from "../../lib/api-error";

import type { ActionPayload } from "./action-draft";

/** Typed calls to the agent's `/tools` and the workspace `/secrets` vault. Failures throw `ApiError`. */

const paramSchema = z.object({
  type: z.string(),
  description: z.string().optional(),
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
  inputSchema: z.object({ properties: z.record(z.string(), paramSchema) }),
  config: z.object({
    kind: z.string(),
    method: z.string().optional(),
    urlTemplate: z.string().optional(),
  }),
  createdAt: z.string(),
});

export type AgentAction = z.infer<typeof actionSchema>;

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

const toolsBase = (orgId: string, agentId: string) =>
  `/api/organizations/${orgId}/agents/${agentId}/tools`;

const json = {
  credentials: "include",
  headers: { "content-type": "application/json" },
} as const;

/** The API refused for lack of permission (or membership). */
export function isForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

async function send<T>(
  url: string,
  init: RequestInit,
  schema: z.ZodType<T>,
): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw await toApiError(res);
  return schema.parse(await res.json());
}

export async function fetchActions(orgId: string, agentId: string) {
  const data = await send(
    toolsBase(orgId, agentId),
    { credentials: "include" },
    z.object({ tools: z.array(actionSchema) }),
  );
  return data.tools.filter((tool) => tool.kind === "http_action");
}

export async function createAction(
  orgId: string,
  agentId: string,
  payload: ActionPayload,
) {
  return send(
    toolsBase(orgId, agentId),
    { ...json, method: "POST", body: JSON.stringify(payload) },
    z.object({ tool: actionSchema }),
  );
}

export async function setActionEnabled(
  orgId: string,
  agentId: string,
  toolId: string,
  enabled: boolean,
) {
  return send(
    `${toolsBase(orgId, agentId)}/${toolId}`,
    { ...json, method: "PATCH", body: JSON.stringify({ enabled }) },
    z.object({ tool: actionSchema }),
  );
}

export async function deleteAction(
  orgId: string,
  agentId: string,
  toolId: string,
) {
  return send(
    `${toolsBase(orgId, agentId)}/${toolId}`,
    { credentials: "include", method: "DELETE" },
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
  return send(
    `${toolsBase(orgId, agentId)}/${toolId}/invoke`,
    { ...json, method: "POST", body: JSON.stringify({ args }) },
    invokeResultSchema,
  );
}

export async function decideInvocation(
  orgId: string,
  agentId: string,
  invocationId: string,
  decision: "approve" | "reject",
) {
  return send(
    `${toolsBase(orgId, agentId)}/invocations/${invocationId}/${decision}`,
    { ...json, method: "POST", body: JSON.stringify({}) },
    z.object({ invocation: invocationSchema, result: z.unknown().optional() }),
  );
}

/** HTTP action calls only, filtered by the API before its 100-row limit. */
export async function fetchInvocations(orgId: string, agentId: string) {
  const data = await send(
    `${toolsBase(orgId, agentId)}/invocations?kind=http_action`,
    { credentials: "include" },
    z.object({ invocations: z.array(invocationSchema) }),
  );
  return data.invocations;
}

export async function fetchSecrets(orgId: string) {
  const data = await send(
    `/api/organizations/${orgId}/secrets`,
    { credentials: "include" },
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
  return send(
    `/api/organizations/${orgId}/secrets`,
    {
      ...json,
      method: "POST",
      body: JSON.stringify({ name, value, allowedHosts }),
    },
    z.object({ secret: secretSchema }),
  );
}

/** Owner-only: replaces the hosts a secret may be sent to. */
export async function updateSecretHosts(
  orgId: string,
  secretId: string,
  allowedHosts: string[],
) {
  return send(
    `/api/organizations/${orgId}/secrets/${secretId}`,
    { ...json, method: "PATCH", body: JSON.stringify({ allowedHosts }) },
    z.object({ secret: secretSchema }),
  );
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

export function fetchWebSearch(orgId: string, agentId: string) {
  return send(
    `${toolsBase(orgId, agentId)}/web-search`,
    { credentials: "include" },
    webSearchSchema,
  );
}

export function saveWebSearch(
  orgId: string,
  agentId: string,
  settings: { enabled: boolean; domains: string[] },
) {
  return send(
    `${toolsBase(orgId, agentId)}/web-search`,
    { ...json, method: "PUT", body: JSON.stringify(settings) },
    webSearchSchema,
  );
}
