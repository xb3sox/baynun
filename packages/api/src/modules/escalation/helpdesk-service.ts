import * as z from "zod";

import { and, asc, desc, eq, inArray, isNull } from "@workspace/db";
import {
  chatwootMapping,
  conversation,
  helpdeskConnection,
  helpdeskTicket,
  message,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../tools/secrets-vault";
import { createDefaultEscalationProvider } from "./builtin-adapter";
import {
  createFreshdeskEscalationAdapter,
  verifyFreshdeskCredentials,
} from "./freshdesk-adapter";
import { HandoffTransitionError, transitionConversation } from "./handoff";
import { helpdeskErrorStatus } from "./helpdesk-common";
import {
  createHubspotEscalationAdapter,
  verifyHubspotCredentials,
} from "./hubspot-adapter";
import {
  createZendeskEscalationAdapter,
  verifyZendeskCredentials,
} from "./zendesk-adapter";

import type { AuditTx } from "../audit/service";
import type {
  EscalationHandoffInput,
  EscalationHandoffOutput,
  IEscalationProvider,
} from "../core/contracts";
import type { HandoffActor } from "./handoff";
import type { HelpdeskAdapterOptions } from "./helpdesk-common";
import type {
  HelpdeskProvider,
  SelectHelpdeskConnection,
} from "@workspace/db/schema";

/**
 * Per-workspace helpdesk handoffs (issue #524). A workspace with an enabled
 * helpdesk connection hands off to it; every other workspace keeps the
 * deployment's env-based Chatwoot inbox or the built-in inbox.
 */

export const HELPDESK_PROVIDERS = [
  "zendesk",
  "hubspot",
  "freshdesk",
] as const satisfies readonly HelpdeskProvider[];

const credentialsSchema = z.object({
  apiToken: z.string().min(1),
  /** Zendesk only: the agent the API token belongs to. */
  email: z.string().optional(),
  webhookSecret: z.string().optional(),
});

export type HelpdeskCredentials = z.infer<typeof credentialsSchema>;

/** Vault AAD name: binds the envelope to this workspace + connection. */
function credentialsSecretName(connectionId: string): string {
  return `helpdesk:${connectionId}`;
}

export function encryptHelpdeskCredentials(
  workspaceId: string,
  connectionId: string,
  credentials: HelpdeskCredentials,
): string {
  return encryptWorkspaceSecret(
    workspaceId,
    credentialsSecretName(connectionId),
    JSON.stringify(credentialsSchema.parse(credentials)),
  );
}

export function decryptHelpdeskCredentials(
  row: Pick<
    SelectHelpdeskConnection,
    "id" | "workspaceId" | "credentialsEncrypted"
  >,
): HelpdeskCredentials {
  return credentialsSchema.parse(
    JSON.parse(
      decryptWorkspaceSecret(
        row.workspaceId,
        credentialsSecretName(row.id),
        row.credentialsEncrypted,
      ),
    ),
  );
}

const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HUB_ID = /^\d{1,20}$/;
const VENDOR_HOST: Record<HelpdeskProvider, string | null> = {
  zendesk: ".zendesk.com",
  freshdesk: ".freshdesk.com",
  hubspot: null,
};

/**
 * The account id as stored: a bare subdomain (Zendesk, Freshdesk) or a Hub
 * ID (HubSpot). A pasted URL (`https://acme.zendesk.com/agent`) is reduced
 * to its subdomain. Null when it is not a valid id: API hosts are built
 * from it, so it can never name another host.
 */
export function normalizeHelpdeskAccountId(
  provider: HelpdeskProvider,
  raw: string,
): string | null {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "");
  if (provider === "hubspot") return HUB_ID.test(value) ? value : null;
  const suffix = VENDOR_HOST[provider];
  const subdomain =
    suffix && value.endsWith(suffix) ? value.slice(0, -suffix.length) : value;
  return SUBDOMAIN.test(subdomain) ? subdomain : null;
}

export interface HelpdeskProviderOptions extends HelpdeskAdapterOptions {
  /** HubSpot signs the request URI: the URLs it may have called. */
  webhookUrls?: readonly string[];
}

/** The vendor adapter for one connection (no persistence). */
export function createHelpdeskAdapter(
  row: Pick<SelectHelpdeskConnection, "provider" | "accountId">,
  credentials: HelpdeskCredentials,
  options: HelpdeskProviderOptions = {},
): IEscalationProvider {
  switch (row.provider) {
    case "zendesk":
      return createZendeskEscalationAdapter(
        {
          subdomain: row.accountId,
          email: credentials.email ?? "",
          apiToken: credentials.apiToken,
          webhookSecret: credentials.webhookSecret,
        },
        options,
      );
    case "hubspot":
      return createHubspotEscalationAdapter(
        {
          portalId: row.accountId,
          accessToken: credentials.apiToken,
          clientSecret: credentials.webhookSecret,
          webhookUrls: options.webhookUrls,
        },
        options,
      );
    case "freshdesk":
      return createFreshdeskEscalationAdapter(
        {
          domain: row.accountId,
          apiKey: credentials.apiToken,
          webhookSecret: credentials.webhookSecret,
        },
        options,
      );
  }
}

/**
 * One authenticated read with the entered credentials, before they are
 * saved: throws the vendor's refusal (see `helpdeskErrorStatus`).
 */
export async function verifyHelpdeskCredentials(
  row: Pick<SelectHelpdeskConnection, "provider" | "accountId">,
  credentials: HelpdeskCredentials,
  options: HelpdeskAdapterOptions = {},
): Promise<void> {
  switch (row.provider) {
    case "zendesk":
      return verifyZendeskCredentials(
        {
          subdomain: row.accountId,
          email: credentials.email ?? "",
          apiToken: credentials.apiToken,
        },
        options,
      );
    case "hubspot":
      return verifyHubspotCredentials(
        { accessToken: credentials.apiToken },
        options,
      );
    case "freshdesk":
      return verifyFreshdeskCredentials(
        { domain: row.accountId, apiKey: credentials.apiToken },
        options,
      );
  }
}

const TRANSCRIPT_SENDERS = ["visitor", "agent", "human"] as const;
const TRANSCRIPT_LIMIT = 50;

/** The conversation's latest visitor-visible messages, oldest first. */
async function loadTranscript(workspaceId: string, conversationId: string) {
  const rows = await db
    .select({
      role: message.senderType,
      content: message.content,
      timestamp: message.createdAt,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(conversation.workspaceId, workspaceId),
        inArray(message.senderType, [...TRANSCRIPT_SENDERS]),
      ),
    )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(TRANSCRIPT_LIMIT);
  return rows.reverse();
}

/**
 * Maps the conversation to its new ticket. Any Chatwoot mapping is dropped
 * in the same transaction, so visitor messages and webhooks follow the
 * newest handoff only.
 */
async function recordHelpdeskTicket(input: {
  workspaceId: string;
  connectionId: string;
  conversationId: string;
  externalTicketId: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(chatwootMapping)
      .where(
        and(
          eq(chatwootMapping.workspaceId, input.workspaceId),
          eq(chatwootMapping.conversationId, input.conversationId),
        ),
      );
    await tx
      .insert(helpdeskTicket)
      .values(input)
      .onConflictDoUpdate({
        target: [helpdeskTicket.conversationId],
        set: {
          connectionId: input.connectionId,
          externalTicketId: input.externalTicketId,
        },
      });
  });
}

/**
 * The workspace's helpdesk as an escalation provider: the handoff ticket
 * carries the full recent transcript (not only the last few messages) and
 * is mapped to the conversation once created.
 */
export function createWorkspaceHelpdeskProvider(
  row: SelectHelpdeskConnection,
  options: HelpdeskProviderOptions = {},
): IEscalationProvider {
  const adapter = createHelpdeskAdapter(
    row,
    decryptHelpdeskCredentials(row),
    options,
  );
  return {
    ...adapter,
    kind: "helpdesk",
    async createHandoff(input) {
      if (input.workspaceId !== row.workspaceId) {
        throw new Error("Helpdesk connection belongs to another workspace");
      }
      const transcript = await loadTranscript(
        input.workspaceId,
        input.conversationId,
      );
      const handoff = await adapter.createHandoff({
        ...input,
        recentMessages:
          transcript.length > 0 ? transcript : input.recentMessages,
      });
      await recordHelpdeskTicket({
        workspaceId: row.workspaceId,
        connectionId: row.id,
        conversationId: input.conversationId,
        externalTicketId: handoff.externalConversationId,
      });
      return handoff;
    },
  };
}

export async function findEnabledHelpdeskConnection(
  workspaceId: string,
): Promise<SelectHelpdeskConnection | undefined> {
  const [row] = await db
    .select()
    .from(helpdeskConnection)
    .where(
      and(
        eq(helpdeskConnection.workspaceId, workspaceId),
        eq(helpdeskConnection.enabled, true),
      ),
    )
    .limit(1);
  return row;
}

/**
 * The provider a new handoff of this workspace goes to: its enabled helpdesk,
 * else the deployment default (env Chatwoot or the built-in inbox).
 */
export async function resolveWorkspaceEscalationProvider(
  workspaceId: string,
  availableAgents?: number,
): Promise<IEscalationProvider> {
  const row = await findEnabledHelpdeskConnection(workspaceId);
  const helpdesk = row ? openHelpdeskProvider(row) : undefined;
  return helpdesk ?? createDefaultEscalationProvider(availableAgents);
}

/**
 * Opens the handoff with `provider`. A workspace helpdesk that fails (a
 * revoked or mistyped token, an outage) must not leave the visitor without
 * a person: the deployment default (env Chatwoot or the built-in inbox)
 * takes the handoff instead. Returns the provider that took it.
 */
export async function openHandoff(
  provider: IEscalationProvider,
  input: EscalationHandoffInput,
  availableAgents?: number,
): Promise<{
  provider: IEscalationProvider;
  handoff: EscalationHandoffOutput;
}> {
  try {
    return { provider, handoff: await provider.createHandoff(input) };
  } catch (error) {
    if (provider.kind !== "helpdesk") throw error;
    logger.warn(
      {
        action: "escalation.helpdesk_handoff_failed",
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        status: helpdeskErrorStatus(error) ?? null,
      },
      "Helpdesk handoff failed; the default provider takes it",
    );
    const fallback = createDefaultEscalationProvider(availableAgents);
    return { provider: fallback, handoff: await fallback.createHandoff(input) };
  }
}

/**
 * The connection's provider, or undefined when its credentials no longer
 * open (e.g. after a vault key rotation): the handoff then goes to the
 * default provider instead of failing, until an admin reconnects.
 */
function openHelpdeskProvider(
  row: SelectHelpdeskConnection,
): IEscalationProvider | undefined {
  try {
    return createWorkspaceHelpdeskProvider(row);
  } catch {
    logger.warn(
      `[helpdesk] credentials of connection ${row.id} cannot be read; using the default provider`,
    );
    return undefined;
  }
}

/**
 * Where a visitor message on a conversation handed off to the workspace's
 * helpdesk is forwarded (a note on its ticket); undefined when the
 * conversation has no ticket on an enabled connection.
 */
export async function findHelpdeskForwardTarget(
  workspaceId: string,
  conversationId: string,
): Promise<
  { adapter: IEscalationProvider; externalConversationId: string } | undefined
> {
  const [found] = await db
    .select({ connection: helpdeskConnection, ticket: helpdeskTicket })
    .from(helpdeskTicket)
    .innerJoin(
      helpdeskConnection,
      eq(helpdeskConnection.id, helpdeskTicket.connectionId),
    )
    .where(
      and(
        eq(helpdeskTicket.workspaceId, workspaceId),
        eq(helpdeskTicket.conversationId, conversationId),
        eq(helpdeskConnection.workspaceId, workspaceId),
        eq(helpdeskConnection.enabled, true),
      ),
    )
    .limit(1);
  const adapter = found ? openHelpdeskProvider(found.connection) : undefined;
  if (!found || !adapter) return undefined;
  return { adapter, externalConversationId: found.ticket.externalTicketId };
}

/**
 * Hands a connection's open handoffs back to the AI when the connection is
 * turned off, removed or replaced, in the caller's transaction (one audited
 * `resume_ai` per conversation): nothing would forward the visitor's
 * messages to the ticket or bring its replies back. A conversation handed to
 * Chatwoot since keeps it. The released tickets' mappings are dropped, so a
 * later webhook of such a ticket cannot take the conversation back.
 * Returns the released conversation ids.
 */
export async function releaseHelpdeskHandoffs(
  tx: AuditTx,
  input: {
    workspaceId: string;
    connectionId: string;
    actor: HandoffActor;
    reason: string;
  },
): Promise<string[]> {
  const open = await tx
    .select({ conversationId: helpdeskTicket.conversationId })
    .from(helpdeskTicket)
    .innerJoin(
      conversation,
      and(
        eq(conversation.id, helpdeskTicket.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .leftJoin(
      chatwootMapping,
      and(
        eq(chatwootMapping.conversationId, helpdeskTicket.conversationId),
        eq(chatwootMapping.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(helpdeskTicket.workspaceId, input.workspaceId),
        eq(helpdeskTicket.connectionId, input.connectionId),
        eq(conversation.status, "escalated"),
        isNull(chatwootMapping.id),
      ),
    )
    .orderBy(asc(helpdeskTicket.conversationId));
  if (open.length === 0) return [];
  const ids = open.map((row) => row.conversationId);

  // Every row lock before the first audit write (whose chain lock is held to
  // commit), in one order: the lock order of a single transition.
  await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, input.workspaceId),
        inArray(conversation.id, ids),
      ),
    )
    .orderBy(asc(conversation.id))
    .for("update");

  const released: string[] = [];
  for (const conversationId of ids) {
    try {
      await transitionConversation(
        {
          workspaceId: input.workspaceId,
          conversationId,
          event: "resume_ai",
          onlyFrom: ["escalated"],
          actor: input.actor,
          reason: input.reason,
        },
        tx,
      );
      released.push(conversationId);
    } catch (error) {
      // Moved on meanwhile (resolved, handed back): nothing to release.
      if (!(error instanceof HandoffTransitionError)) throw error;
    }
  }
  if (released.length > 0) {
    await tx
      .delete(helpdeskTicket)
      .where(
        and(
          eq(helpdeskTicket.workspaceId, input.workspaceId),
          eq(helpdeskTicket.connectionId, input.connectionId),
          inArray(helpdeskTicket.conversationId, released),
        ),
      );
  }
  return released;
}
