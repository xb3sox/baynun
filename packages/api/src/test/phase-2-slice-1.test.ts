import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  chatwootMapping,
  conversation,
  dataSource,
  documentChunk,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";

import { env } from "../env";
import { appRouter } from "../index";
import {
  createEscalationRouter,
  createUnsubscribeToken,
} from "../modules/escalation/webhook";
import { createUnpdfDocumentParser } from "../modules/knowledge/parser";
import { retrieveWorkspaceChunks } from "../modules/retrieval/retrieval-service";
import { drainIngestionJobs } from "./knowledge-worker";

// Built-in handoff is the default when Chatwoot is not configured (as in
// tests). Select the Chatwoot provider explicitly so this suite keeps covering
// the Chatwoot escalation + webhook path end to end.
vi.mock("../modules/escalation/builtin-adapter", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/escalation/builtin-adapter")
    >();
  const { createChatwootEscalationAdapter } =
    await import("../modules/escalation/chatwoot-adapter");
  return {
    ...actual,
    createDefaultEscalationProvider: (availableAgents?: number) =>
      createChatwootEscalationAdapter({
        liveSyncEnabled: true,
        availableAgents,
      }),
  };
});

// Emails are read here instead of being sent.
const mail = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: async (email: Record<string, unknown>) => {
    mail.push(email);
  },
}));
const replyEmails = () =>
  mail.filter(({ template }) => template === EmailTemplate.VISITOR_REPLY);

/** The app's own address: hosted chat pages are allowed from there. */
const ORIGIN = process.env.URL ?? "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const WEBHOOK_SECRET = "phase2-chatwoot-secret";
const unsubscribeUrl = (id: string, token = createUnsubscribeToken(id)) =>
  `http://localhost/unsubscribe/${id}?token=${token}`;

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

function signChatwootPayload(payload: string, secret: string) {
  return `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
}

describe("Phase 2 Slice 1: Multi-Format/Tabular Ingestion, Widget, Hosted Chat & Live Chatwoot Sync", () => {
  let ownerCookie = "";
  let orgId = "";
  const orgSlug = `p2-org-${RUN_ID}`;
  let agentId = "";
  const agentSlug = `p2-support-${RUN_ID}`;
  let csvSourceId = "";

  beforeAll(async () => {
    const email = `p2-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Phase 2 Owner" },
    });
    createdUserIds.push(signUp.user.id);

    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, signUp.user.id));

    const signInRes = await appRouter.request(
      `${ORIGIN}/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ email, password: PASSWORD }),
      },
    );
    ownerCookie = signInRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    const org = await auth.api.createOrganization({
      body: {
        name: `Phase2 Org ${RUN_ID}`,
        slug: orgSlug,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgId = org.id;
    createdOrgIds.push(orgId);

    const createAgentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "Baynun Support Bot",
          slug: agentSlug,
          systemPrompt:
            "Answer customer billing and SLA questions using verified sources only.",
        }),
      },
    );
    if (createAgentRes.status !== 201) {
      throw new Error(`Failed to create test agent: ${createAgentRes.status}`);
    }
    const createdAgentJson = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await createAgentRes.json());
    agentId = createdAgentJson.agent.id;
  }, 30_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  it("P2-01 & P2-02: ingests Markdown, Q&A, CSV, preserves live index on failed update, and replaces chunks atomically", async () => {
    const parser = createUnpdfDocumentParser();
    const csvContent = [
      "Plan,Price,SLA",
      "Starter,$49,99.5%",
      "Enterprise,$499,99.99%",
    ].join("\n");

    const parsedCsv = await parser.parse({
      workspaceId: orgId,
      sourceId: "preview_csv",
      fileBuffer: Buffer.from(csvContent, "utf8"),
      contentType: "text/csv",
      filename: "pricing.csv",
    });
    expect(parsedCsv.extractedTablesCount).toBe(1);
    // One chunk per row, so a question about one plan matches that row.
    expect(parsedCsv.chunks.length).toBe(2);
    expect(parsedCsv.chunks[1]?.content).toBe(
      "Row 2: Plan: Enterprise | Price: $499 | SLA: 99.99%",
    );
    expect(parsedCsv.chunks[1]?.tableMarkdown).toContain(
      "| Plan | Price | SLA |",
    );

    const mdRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "onboarding-guide.md",
          type: "file",
          contentType: "text/markdown",
          content:
            "# Onboarding Guide\n\nAnnual subscriptions include a 30-day money-back guarantee.",
        }),
      },
    );
    expect(mdRes.status).toBe(202);

    const qaRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "support-faq.qa.json",
          type: "qa",
          contentType: "application/x-qa+json",
          content: JSON.stringify([
            {
              question: "Do you offer SSO on Starter?",
              answer: "SAML SSO is included on the Enterprise plan.",
            },
          ]),
        }),
      },
    );
    expect(qaRes.status).toBe(202);

    const csvRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "pricing.csv",
          type: "file",
          contentType: "text/csv",
          content: csvContent,
        }),
      },
    );
    expect(csvRes.status).toBe(202);
    const csvOutcome = z
      .object({ sourceId: z.string(), status: z.literal("queued") })
      .parse(await csvRes.json());
    csvSourceId = csvOutcome.sourceId;
    // The worker indexes the three queued sources.
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { status: "ready" },
      { status: "ready" },
      { status: "ready" },
    ]);

    // Failed re-index on a ready source must preserve live index and chunks
    const badUpdateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          sourceId: csvSourceId,
          name: "broken.json",
          type: "file",
          contentType: "application/json",
          content: "{invalid-json",
        }),
      },
    );
    expect(badUpdateRes.status).toBe(202);
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { sourceId: csvSourceId, status: "failed" },
    ]);

    const [afterFailedUpdate] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, csvSourceId))
      .limit(1);
    expect(afterFailedUpdate?.status).toBe("ready");

    const retrieval = await retrieveWorkspaceChunks({
      workspaceId: orgId,
      agentId,
      query: "What is the Enterprise plan SLA?",
      scoreThreshold: 0.2,
    });
    expect(
      retrieval.chunks.some(
        (c) => c.content.includes("Enterprise") && c.content.includes("99.99%"),
      ),
    ).toBe(true);

    // Valid re-index replaces old chunks atomically with 0 stale vectors
    const updatedCsv = [
      "Plan,Price,SLA",
      "Starter,$49,99.5%",
      "Enterprise,$499,99.999%",
    ].join("\n");
    const reindexRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          sourceId: csvSourceId,
          name: "pricing.csv",
          type: "file",
          contentType: "text/csv",
          content: updatedCsv,
        }),
      },
    );
    expect(reindexRes.status).toBe(202);
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { sourceId: csvSourceId, status: "ready" },
    ]);

    const dbChunks = await db
      .select()
      .from(documentChunk)
      .where(eq(documentChunk.sourceId, csvSourceId));
    expect(dbChunks.length).toBe(2);
    const contents = dbChunks.map((chunk) => chunk.content).join("\n");
    expect(contents).toContain("99.999%");
    expect(contents).not.toContain("SLA: 99.99%");
  }, 30_000);

  it("P2-07, P2-08, P2-09: enforces visitor tokens, domain allowlist, hosted origin, bundle < 20KB, and resume", async () => {
    const patchRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          branding: {
            primaryColor: "#7c3aed",
            position: "bottom-left",
            theme: "dark",
            showPoweredBy: true,
          },
          suggestedPrompts: ["What is the Enterprise plan SLA?"],
        }),
      },
    );
    expect(patchRes.status).toBe(200);

    const publishRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/releases`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ changelog: "Initial public widget release" }),
      },
    );
    expect(publishRes.status).toBe(201);

    // Reject overly broad TLD wildcard (*.com)
    const broadDomainRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/domains`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ domain: "*.com" }),
      },
    );
    expect(broadDomainRes.status).toBe(422);

    const addDomainRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/domains`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ domain: "*.customer.example.com" }),
      },
    );
    expect(addDomainRes.status).toBe(201);

    // Customer allowlisted origin + hosted app origin are both allowed
    const allowedCfgRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/config`,
      {
        method: "GET",
        headers: { origin: "https://app.customer.example.com" },
      },
    );
    expect(allowedCfgRes.status).toBe(200);
    const cfgRaw = await allowedCfgRes.text();
    expect(cfgRaw).not.toContain("systemPrompt");
    expect(cfgRaw).not.toContain(orgId);
    const cfgJson = z
      .object({
        agent: z.object({
          branding: z.object({
            primaryColor: z.string(),
            position: z.string(),
            theme: z.string().optional(),
          }),
          suggestedPrompts: z.array(z.string()),
        }),
      })
      .parse(JSON.parse(cfgRaw));
    expect(cfgJson.agent.branding.primaryColor).toBe("#7c3aed");
    // The saved chat colours reach the widget (#1053).
    expect(cfgJson.agent.branding.theme).toBe("dark");
    expect(cfgJson.agent.suggestedPrompts).toEqual([
      "What is the Enterprise plan SLA?",
    ]);

    const hostedCfgRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/config`,
      {
        method: "GET",
        headers: { origin: ORIGIN },
      },
    );
    expect(hostedCfgRes.status).toBe(200);

    const disallowedCfgRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/config`,
      {
        method: "GET",
        headers: { origin: "https://evil.example.com" },
      },
    );
    expect(disallowedCfgRes.status).toBe(403);

    // Widget CORS uses credentials: false, while credentialed global routes never reflect untrusted origins
    expect(
      allowedCfgRes.headers.get("access-control-allow-credentials"),
    ).toBeNull();
    const evilOrgCorsRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents`,
      {
        method: "GET",
        headers: { origin: "https://evil.example.com" },
      },
    );
    expect(
      evilOrgCorsRes.headers.get("access-control-allow-origin"),
    ).toBeNull();

    const unknownSlugRes = await appRouter.request(
      `${ORIGIN}/api/widget/by-slug/unknown-slug-404`,
    );
    expect(unknownSlugRes.status).toBe(404);

    // Slugs are only unique per workspace: a bare slug never resolves (#47).
    const bareSlugRes = await appRouter.request(
      `${ORIGIN}/api/widget/by-slug/${agentSlug}`,
    );
    expect(bareSlugRes.status).toBe(404);

    const workspaceSlugRes = await appRouter.request(
      `${ORIGIN}/api/widget/by-workspace/${orgSlug}/${agentSlug}`,
    );
    expect(workspaceSlugRes.status).toBe(200);

    const widgetJsPath = fileURLToPath(
      new URL("../../../../apps/web/public/widget.js", import.meta.url),
    );
    const widgetBytes = readFileSync(widgetJsPath);
    expect(widgetBytes.toString("utf8")).toContain("attachShadow");
    const gzippedBytes = gzipSync(widgetBytes);
    expect(gzippedBytes.byteLength).toBeLessThan(20 * 1024);

    // Reject client-chosen conversationId PK on creation
    const forgedConvRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
        },
        body: JSON.stringify({
          conversationId: "attacker_forged_pk_1",
          messages: [{ role: "user", content: "Hello" }],
        }),
      },
    );
    expect(forgedConvRes.status).toBe(404);

    const streamRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
        },
        body: JSON.stringify({
          messages: [
            { role: "user", content: "What is the Enterprise plan SLA?" },
          ],
        }),
      },
    );
    expect(streamRes.status).toBe(200);
    const convId = streamRes.headers.get("X-Conversation-Id");
    const visitorToken = streamRes.headers.get("X-Visitor-Token");
    expect(convId).toBeTruthy();
    expect(visitorToken).toBeTruthy();
    const visitorMessageId = streamRes.headers.get("X-Visitor-Message-Id");
    expect(visitorMessageId).toBeTruthy();
    expect(
      streamRes.headers
        .get("access-control-expose-headers")
        ?.toLowerCase()
        .split(/\s*,\s*/),
    ).toContain("x-visitor-message-id");
    await streamRes.text();

    // Reading conversation history without X-Visitor-Token must fail with 401
    const unauthHistoryRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/messages`,
      {
        method: "GET",
        headers: { origin: "https://app.customer.example.com" },
      },
    );
    expect(unauthHistoryRes.status).toBe(401);

    const historyRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/messages`,
      {
        method: "GET",
        headers: {
          origin: "https://app.customer.example.com",
          "x-visitor-token": visitorToken!,
        },
      },
    );
    expect(historyRes.status).toBe(200);
    const historyRaw = await historyRes.text();
    const historyJson = z
      .object({
        messages: z.array(
          z.object({
            id: z.string(),
            senderType: z.enum(["visitor", "agent", "human"]),
            content: z.string(),
            replyTo: z.string().nullable(),
          }),
        ),
      })
      .parse(JSON.parse(historyRaw));
    expect(historyJson.messages.length).toBeGreaterThanOrEqual(2);
    expect(historyJson.messages[0]?.senderType).toBe("visitor");
    expect(historyJson.messages[1]?.senderType).toBe("agent");
    // The header names this visitor's stored turn in this conversation.
    expect(historyJson.messages[0]?.id).toBe(visitorMessageId);
    // The stored reply names the turn it answers; raw metadata stays private.
    expect(historyJson.messages[0]?.replyTo).toBeNull();
    expect(historyJson.messages[1]?.replyTo).toBe(visitorMessageId);
    const [storedReply] = await db
      .select({ metadata: message.metadata })
      .from(message)
      .where(eq(message.id, historyJson.messages[1]!.id));
    expect(storedReply?.metadata).toMatchObject({ replyTo: visitorMessageId });
    expect(historyRaw).not.toContain('"metadata"');

    // Incremental resume via afterMessageId returns empty after latest message
    const lastId = historyJson.messages[historyJson.messages.length - 1]!.id;
    const deltaRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/messages?afterMessageId=${encodeURIComponent(lastId)}`,
      {
        method: "GET",
        headers: {
          origin: "https://app.customer.example.com",
          "x-visitor-token": visitorToken!,
        },
      },
    );
    expect(deltaRes.status).toBe(200);
    const deltaJson = z
      .object({ messages: z.array(z.unknown()) })
      .parse(await deltaRes.json());
    expect(deltaJson.messages.length).toBe(0);
  }, 30_000);

  it("retries an already-stored visitor message by id without storing it again (#180)", async () => {
    const widgetOrigin = "https://app.customer.example.com";
    const question = "Is there a Starter plan SLA?";
    const firstRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: widgetOrigin },
        body: JSON.stringify({
          messages: [{ role: "user", content: question }],
        }),
      },
    );
    expect(firstRes.status).toBe(200);
    const convId = firstRes.headers.get("X-Conversation-Id")!;
    let token = firstRes.headers.get("X-Visitor-Token")!;
    const storedId = firstRes.headers.get("X-Visitor-Message-Id")!;
    expect(storedId).toBeTruthy();
    await firstRes.text();

    // The stream broke after the visitor message was stored: no reply yet.
    await db
      .delete(message)
      .where(
        and(
          eq(message.conversationId, convId),
          eq(message.senderType, "agent"),
        ),
      );

    const retry = (body: Record<string, unknown>, visitorToken = token) =>
      appRouter.request(`${ORIGIN}/api/widget/${agentId}/chat/stream`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: widgetOrigin,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: question }],
          ...body,
        }),
      });
    const rows = () =>
      db
        .select({
          id: message.id,
          senderType: message.senderType,
          content: message.content,
          metadata: message.metadata,
        })
        .from(message)
        .where(eq(message.conversationId, convId));

    // A retry needs its conversation, the visitor token, and a visitor
    // message of that conversation.
    expect((await retry({ retryOfMessageId: storedId })).status).toBe(422);
    expect(
      (
        await retry(
          { conversationId: convId, retryOfMessageId: storedId },
          "vis_forged:token",
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await retry({
          conversationId: convId,
          retryOfMessageId: "msg_not_in_this_conversation",
        })
      ).status,
    ).toBe(404);

    const retried = await retry({
      conversationId: convId,
      retryOfMessageId: storedId,
    });
    expect(retried.status).toBe(200);
    expect(retried.headers.get("X-Visitor-Message-Id")).toBe(storedId);
    token = retried.headers.get("X-Visitor-Token") ?? token;
    const retriedText = await retried.text();

    const afterRetry = await rows();
    expect(afterRetry.filter((m) => m.senderType === "visitor")).toHaveLength(
      1,
    );
    const replies = afterRetry.filter((m) => m.senderType === "agent");
    expect(replies).toHaveLength(1);
    expect(replies[0]?.metadata).toMatchObject({ replyTo: storedId });

    // Idempotent: the stored reply comes back; nothing is generated again.
    const again = await retry({
      conversationId: convId,
      retryOfMessageId: storedId,
    });
    expect(again.status).toBe(200);
    expect(again.headers.get("X-Visitor-Message-Id")).toBe(storedId);
    const againText = await again.text();
    const replyContent = replies[0]!.content;
    expect(againText).toContain(`"delta":${JSON.stringify(replyContent)}`);
    expect(retriedText.length).toBeGreaterThan(0);
    const afterAgain = await rows();
    expect(afterAgain).toHaveLength(afterRetry.length);
  }, 30_000);

  it("P2-10, P2-11, P2-12: enforces honest offline fallback, signed unsubscribe, human reply sync, and repeated handback cycles", async () => {
    // 1) Start conversation & test honest offline default when Chatwoot is not configured
    const offlineStart = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "What is the Starter price?" }],
        }),
      },
    );
    expect(offlineStart.status).toBe(200);
    const offlineConvId = offlineStart.headers.get("X-Conversation-Id")!;
    const offlineToken = offlineStart.headers.get("X-Visitor-Token")!;
    await offlineStart.text();

    // Unauthenticated escalation without visitor token -> 401
    const unauthEscalate = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${offlineConvId}/escalate`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
        },
        body: JSON.stringify({ reason: "user_request" }),
      },
    );
    expect(unauthEscalate.status).toBe(401);

    const offlineEscalateRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${offlineConvId}/escalate`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // The default locale is Arabic; this assertion checks the English copy.
          "accept-language": "en",
          origin: "https://app.customer.example.com",
          "x-visitor-token": offlineToken,
        },
        body: JSON.stringify({
          reason: "user_request",
          visitorEmail: "visitor@example.com",
        }),
      },
    );
    expect(offlineEscalateRes.status).toBe(200);
    const offlineBody = z
      .object({
        status: z.literal("escalated"),
        handoffStatus: z.enum(["assigned", "queued"]),
        onlineAgents: z.number(),
        statusMessage: z.string(),
      })
      .parse(await offlineEscalateRes.json());
    expect(offlineBody.handoffStatus).toBe("queued");
    expect(offlineBody.onlineAgents).toBe(0);
    expect(offlineBody.statusMessage.toLowerCase()).toContain("offline");

    // 2) Start conversation & escalate with online agent availability
    const onlineStart = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "I need billing help." }],
        }),
      },
    );
    expect(onlineStart.status).toBe(200);
    const onlineConvId = onlineStart.headers.get("X-Conversation-Id")!;
    const onlineToken = onlineStart.headers.get("X-Visitor-Token")!;
    await onlineStart.text();

    const escalateRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${onlineConvId}/escalate`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
          "x-visitor-token": onlineToken,
          "x-test-available-agents": "1",
        },
        body: JSON.stringify({
          reason: "user_request",
          visitorEmail: "visitor@example.com",
        }),
      },
    );
    expect(escalateRes.status).toBe(200);
    const escalateJson = z
      .object({
        status: z.literal("escalated"),
        handoffStatus: z.enum(["assigned", "queued"]),
        onlineAgents: z.number(),
        externalConversationId: z.string(),
      })
      .parse(await escalateRes.json());
    expect(escalateJson.handoffStatus).toBe("assigned");
    expect(escalateJson.onlineAgents).toBeGreaterThanOrEqual(1);

    // While escalated, visitor messages route to human support without AI overriding
    const whileEscalatedRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
          "x-visitor-token": onlineToken,
        },
        body: JSON.stringify({
          conversationId: onlineConvId,
          messages: [{ role: "user", content: "Are you there?" }],
        }),
      },
    );
    expect(whileEscalatedRes.status).toBe(200);
    expect(whileEscalatedRes.headers.get("X-Escalated")).toBe("true");
    await whileEscalatedRes.text();

    // 3) Outbound human webhook inserts message + triggers one email fallback audit event (without PII)
    const webhookRouter = createEscalationRouter(WEBHOOK_SECRET);
    const cwAccountId = env.CHATWOOT_ACCOUNT_ID ?? "acct_default";
    const nowSec = String(Math.floor(Date.now() / 1000));

    const humanReplyPayload = JSON.stringify({
      id: `msg_${RUN_ID}_1`,
      event: "message_created",
      account: { id: cwAccountId },
      conversation: { id: escalateJson.externalConversationId },
      content: "Hi! Alex from Billing here — reviewing your invoice now.",
      message_type: "outgoing",
    });
    const replySig = signChatwootPayload(humanReplyPayload, WEBHOOK_SECRET);

    const webhookRes = await webhookRouter.request(
      "http://localhost/webhooks/chatwoot",
      {
        method: "POST",
        headers: {
          "x-chatwoot-signature": replySig,
          "x-chatwoot-timestamp": nowSec,
        },
        body: humanReplyPayload,
      },
    );
    expect(webhookRes.status).toBe(200);

    const dupWebhookRes = await webhookRouter.request(
      "http://localhost/webhooks/chatwoot",
      {
        method: "POST",
        headers: {
          "x-chatwoot-signature": replySig,
          "x-chatwoot-timestamp": nowSec,
        },
        body: humanReplyPayload,
      },
    );
    expect(dupWebhookRes.status).toBe(200);
    expect(
      z.object({ deduplicated: z.boolean() }).parse(await dupWebhookRes.json())
        .deduplicated,
    ).toBe(true);

    const emailAuditsBeforeUnsub = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.resourceId, onlineConvId),
          eq(auditEvent.action, "escalation.email_fallback_sent"),
        ),
      );
    expect(emailAuditsBeforeUnsub.length).toBe(1);
    expect(JSON.stringify(emailAuditsBeforeUnsub[0]?.diff)).not.toContain(
      "visitor@example.com",
    );
    expect(JSON.stringify(emailAuditsBeforeUnsub[0]?.diff)).not.toContain(
      `Phase2 Org ${RUN_ID}`,
    );
    // One email, from the business by name, in the English this customer wrote.
    expect(replyEmails()).toEqual([
      {
        to: "visitor@example.com",
        template: EmailTemplate.VISITOR_REPLY,
        locale: "en",
        variables: {
          store: `Phase2 Org ${RUN_ID}`,
          message: "Hi! Alex from Billing here — reviewing your invoice now.",
          unsubscribeUrl: expect.stringContaining(
            `/api/escalation/unsubscribe/${onlineConvId}?token=${createUnsubscribeToken(onlineConvId)}`,
          ),
        },
      },
    ]);

    const syncedMessagesRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${onlineConvId}/messages`,
      {
        method: "GET",
        headers: {
          origin: "https://app.customer.example.com",
          "x-visitor-token": onlineToken,
        },
      },
    );
    const syncedMessages = z
      .object({
        messages: z.array(
          z.object({
            senderType: z.string(),
            content: z.string(),
          }),
        ),
      })
      .parse(await syncedMessagesRes.json());
    expect(
      syncedMessages.messages.some(
        (m) =>
          m.senderType === "human" &&
          m.content.includes("Alex from Billing here"),
      ),
    ).toBe(true);

    // 4) Unsubscribe GET + POST require signed HMAC token
    const missingTokenUnsub = await webhookRouter.request(
      `http://localhost/unsubscribe/${onlineConvId}`,
      { method: "POST" },
    );
    expect(missingTokenUnsub.status).toBe(401);

    const missingTokenGet = await webhookRouter.request(
      `http://localhost/unsubscribe/${onlineConvId}`,
      { method: "GET" },
    );
    expect(missingTokenGet.status).toBe(401);

    // A token signed with any other key is rejected.
    const wrongKeyedToken = createHmac("sha256", "not-the-unsubscribe-key")
      .update(`unsub:${onlineConvId}`)
      .digest("hex");
    const wrongKeyedUnsub = await webhookRouter.request(
      `http://localhost/unsubscribe/${onlineConvId}?token=${wrongKeyedToken}`,
      { method: "POST" },
    );
    expect(wrongKeyedUnsub.status).toBe(401);

    // Links emailed before #47 (webhook-secret signed) still open the confirm
    // page during the legacy grace period.
    const legacyToken = createHmac("sha256", WEBHOOK_SECRET)
      .update(`unsub:${onlineConvId}`)
      .digest("hex");
    expect(createUnsubscribeToken(onlineConvId)).not.toBe(legacyToken);
    const legacyGet = await webhookRouter.request(
      `http://localhost/unsubscribe/${onlineConvId}?token=${legacyToken}`,
      { method: "GET" },
    );
    expect(legacyGet.status).toBe(200);

    const readEscalatedTo = async () => {
      const [row] = await db
        .select({ escalatedTo: conversation.escalatedTo })
        .from(conversation)
        .where(eq(conversation.id, onlineConvId));
      return row?.escalatedTo ?? "";
    };

    // GET only renders a confirm page (link scanners must not unsubscribe).
    const unsubToken = createUnsubscribeToken(onlineConvId);
    const getUnsub = await webhookRouter.request(
      `http://localhost/unsubscribe/${onlineConvId}?token=${encodeURIComponent(unsubToken)}`,
      { method: "GET" },
    );
    expect(getUnsub.status).toBe(200);
    const confirmHtml = await getUnsub.text();
    expect(confirmHtml).toContain('<form method="post"');
    expect(confirmHtml).toContain(`token=${encodeURIComponent(unsubToken)}`);
    expect(await readEscalatedTo()).not.toMatch(/:unsubscribed$/);

    // Through the full app (csrf middleware included): the confirm form's POST
    // must not 403 even when its Origin differs from the API's own origin
    // (www vs apex, http vs https behind a proxy). The token is the guard.
    const validUnsub = await appRouter.request(
      `http://localhost/api/escalation/unsubscribe/${onlineConvId}?token=${encodeURIComponent(unsubToken)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://www.customer-mail-link.example",
        },
      },
    );
    expect(validUnsub.status).toBe(200);
    const doneHtml = await validUnsub.text();
    expect(doneHtml).toContain('data-state="unsubscribed"');
    expect(doneHtml).toContain("تم إلغاء اشتراكك");
    expect(await readEscalatedTo()).toMatch(/:unsubscribed$/);

    const secondReplyPayload = JSON.stringify({
      id: `msg_${RUN_ID}_2`,
      event: "message_created",
      account: { id: cwAccountId },
      conversation: { id: escalateJson.externalConversationId },
      content: "Invoice updated!",
      message_type: "outgoing",
    });
    await webhookRouter.request("http://localhost/webhooks/chatwoot", {
      method: "POST",
      headers: {
        "x-chatwoot-signature": signChatwootPayload(
          secondReplyPayload,
          WEBHOOK_SECRET,
        ),
        "x-chatwoot-timestamp": nowSec,
      },
      body: secondReplyPayload,
    });

    const emailAuditsAfterUnsub = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.resourceId, onlineConvId),
          eq(auditEvent.action, "escalation.email_fallback_sent"),
        ),
      );
    expect(emailAuditsAfterUnsub.length).toBe(1);

    // 5) Repeated status webhooks sharing Chatwoot conversation ID transition resolved -> open -> resolved cleanly
    const sendStatusWebhook = async (
      status: "resolved" | "open",
      stepSeq: number,
    ) => {
      const payload = JSON.stringify({
        id: escalateJson.externalConversationId,
        event: "conversation_status_changed",
        status,
        updated_at: `2026-11-18T08:00:0${stepSeq}Z`,
        account: { id: cwAccountId },
        conversation: {
          id: escalateJson.externalConversationId,
          status,
        },
      });
      return webhookRouter.request("http://localhost/webhooks/chatwoot", {
        method: "POST",
        headers: {
          "x-chatwoot-signature": signChatwootPayload(payload, WEBHOOK_SECRET),
          "x-chatwoot-timestamp": nowSec,
        },
        body: payload,
      });
    };

    expect((await sendStatusWebhook("resolved", 1)).status).toBe(200);
    const [afterResolve] = await db
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, onlineConvId))
      .limit(1);
    expect(afterResolve?.status).toBe("active");

    expect((await sendStatusWebhook("open", 2)).status).toBe(200);
    const [afterReopen] = await db
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, onlineConvId))
      .limit(1);
    expect(afterReopen?.status).toBe("escalated");

    expect((await sendStatusWebhook("resolved", 3)).status).toBe(200);
    const [afterSecondResolve] = await db
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, onlineConvId))
      .limit(1);
    expect(afterSecondResolve?.status).toBe("active");

    const resumedTurnRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.customer.example.com",
          "x-visitor-token": onlineToken,
        },
        body: JSON.stringify({
          conversationId: onlineConvId,
          messages: [
            { role: "user", content: "What is the Enterprise plan SLA?" },
          ],
        }),
      },
    );
    expect(resumedTurnRes.status).toBe(200);
    expect(resumedTurnRes.headers.get("X-Escalated")).toBeNull();
    const resumedBody = await resumedTurnRes.text();
    expect(resumedBody).toContain("99.999%");
  }, 30_000);

  describe("reply email and unsubscribe page", () => {
    const router = createEscalationRouter(WEBHOOK_SECRET);
    const FORM = "application/x-www-form-urlencoded";

    /**
     * A conversation handed to a teammate, whose customer left an email and
     * wrote `messages`, oldest first.
     */
    const startThread = async (
      language?: "ar" | "en",
      messages: readonly string[] = [],
    ) => {
      const key = `${RUN_ID}-${crypto.randomUUID().slice(0, 8)}`;
      const [created] = await db
        .insert(agent)
        .values({
          workspaceId: orgId,
          name: `Agent ${key}`,
          slug: `p2-lang-${key}`,
          status: "active",
          branding: language ? { language } : null,
        })
        .returning({ id: agent.id });
      const [conv] = await db
        .insert(conversation)
        .values({
          workspaceId: orgId,
          agentId: created!.id,
          visitorId: `visitor-${key}`,
          status: "escalated",
          escalatedTo: "visitor@example.com",
        })
        .returning({ id: conversation.id });
      const startedAt = Date.now() - 60_000;
      for (const [index, content] of messages.entries()) {
        await db.insert(message).values({
          conversationId: conv!.id,
          senderType: "visitor",
          content,
          createdAt: new Date(startedAt + index * 1000),
        });
      }
      await db.insert(chatwootMapping).values({
        workspaceId: orgId,
        conversationId: conv!.id,
        chatwootAccountId: "acct_lang",
        chatwootInboxId: "inbox_lang",
        chatwootConversationId: `cw-${key}`,
      });
      return { id: conv!.id, key };
    };

    /** A teammate answers in Chatwoot; returns the email the customer gets. */
    const reply = async (key: string) => {
      const body = JSON.stringify({
        id: `msg-${key}`,
        event: "message_created",
        account: { id: "acct_lang" },
        conversation: { id: `cw-${key}` },
        content: "Yes.",
        message_type: "outgoing",
      });
      const res = await router.request("http://localhost/webhooks/chatwoot", {
        method: "POST",
        headers: {
          "x-chatwoot-signature": signChatwootPayload(body, WEBHOOK_SECRET),
          "x-chatwoot-timestamp": String(Math.floor(Date.now() / 1000)),
        },
        body,
      });
      expect(res.status).toBe(200);
      return replyEmails().at(-1);
    };

    it.each([
      { language: "ar", email: "ar" },
      { language: "en", email: "en" },
      { language: undefined, email: "ar" },
    ] as const)(
      "no customer message, agent language $language: email in $email",
      async ({ language, email }) => {
        const { key } = await startThread(language);
        expect(await reply(key)).toMatchObject({
          locale: email,
          variables: { message: "Yes.", store: `Phase2 Org ${RUN_ID}` },
        });
      },
    );

    it.each([
      {
        name: "English customer, Arabic agent",
        language: "ar",
        messages: ["What is your refund policy?"],
        email: "en",
      },
      {
        name: "English customer, no agent language",
        language: undefined,
        messages: ["What is your refund policy?"],
        email: "en",
      },
      {
        name: "Arabic customer, English agent",
        language: "en",
        messages: ["كم السعر؟"],
        email: "ar",
      },
      {
        name: "customer who changed to English",
        language: "ar",
        messages: ["كم السعر؟", "What is your refund policy?", "iPhone 15?"],
        email: "en",
      },
      {
        name: "no readable text, English agent",
        language: "en",
        messages: ["iPhone 15?", "👍"],
        email: "en",
      },
      {
        name: "no readable text, no agent language",
        language: undefined,
        messages: ["iPhone 15?", "👍"],
        email: "ar",
      },
    ] as const)(
      "$name: email in $email",
      async ({ language, messages, email }) => {
        const { key } = await startThread(language, messages);
        expect(await reply(key)).toMatchObject({ locale: email });
      },
    );

    // The browser asks for `accept`; it only counts when the agent has no
    // language of its own.
    it.each([
      {
        language: "ar",
        accept: "en",
        email: "ar",
        page: '<html lang="ar" dir="rtl">',
        ask: "هل تريد إيقاف رسائل البريد؟",
        done: "تم إلغاء اشتراكك",
      },
      {
        language: "en",
        accept: "ar",
        email: "en",
        page: '<html lang="en" dir="ltr">',
        ask: "Stop email updates?",
        done: "You are unsubscribed",
      },
      {
        language: undefined,
        accept: "en",
        email: "ar",
        page: '<html lang="en" dir="ltr">',
        ask: "Stop email updates?",
        done: "You are unsubscribed",
      },
    ] as const)(
      "agent language $language: email in $email, page as $page",
      async ({ language, accept, email, page, ask, done }) => {
        const { id, key } = await startThread(language);
        expect(await reply(key)).toMatchObject({
          locale: email,
          variables: { message: "Yes.", store: `Phase2 Org ${RUN_ID}` },
        });

        const headers = { "accept-language": accept };
        const asked = await router.request(unsubscribeUrl(id), { headers });
        const askHtml = await asked.text();
        expect(asked.status).toBe(200);
        expect(askHtml).toContain(page);
        expect(askHtml).toContain(ask);

        const stopped = await router.request(unsubscribeUrl(id), {
          method: "POST",
          headers: { ...headers, "content-type": FORM },
        });
        const doneHtml = await stopped.text();
        expect(stopped.status).toBe(200);
        expect(doneHtml).toContain(page);
        expect(doneHtml).toContain(done);
      },
    );

    it("a dead link shows a page that says nothing about the conversation", async () => {
      const { id } = await startThread("ar");
      const headers = { "accept-language": "en" };
      const pages = await Promise.all(
        [
          { address: unsubscribeUrl(id, "bad"), init: { headers } },
          {
            address: unsubscribeUrl(id, "bad"),
            init: {
              method: "POST",
              headers: { ...headers, "content-type": FORM },
            },
          },
          { address: unsubscribeUrl("nobody", "bad"), init: { headers } },
        ].map(async ({ address, init }) => {
          const res = await router.request(address, init);
          expect(res.headers.get("content-type")).toContain("text/html");
          return { status: res.status, html: await res.text() };
        }),
      );

      // One answer, whether the conversation exists or not, and always in the
      // browser's language: the agent's own (Arabic here) would give it away.
      expect(pages.map(({ status }) => status)).toEqual([401, 401, 401]);
      expect(new Set(pages.map(({ html }) => html)).size).toBe(1);
      expect(pages[0]!.html).toContain('<html lang="en" dir="ltr">');
      expect(pages[0]!.html).toContain("This link does not work");
      expect(pages[0]!.html).not.toContain("<form");

      const [untouched] = await db
        .select({ escalatedTo: conversation.escalatedTo })
        .from(conversation)
        .where(eq(conversation.id, id));
      expect(untouched?.escalatedTo).toBe("visitor@example.com");
    });

    it("only a signed link says that its conversation is gone", async () => {
      const address = unsubscribeUrl("nobody");

      const asked = await router.request(address);
      expect(asked.status).toBe(404);
      expect(await asked.text()).toContain('data-state="invalid"');

      const stopped = await router.request(address, { method: "POST" });
      expect(stopped.status).toBe(404);
      expect(await stopped.json()).toMatchObject({ code: "error.not_found" });
    });

    it("other clients keep getting JSON", async () => {
      const { id } = await startThread("en");
      const post = (address: string) =>
        router.request(address, { method: "POST" });

      for (const conversationId of ["nobody", id]) {
        const refused = await post(unsubscribeUrl(conversationId, "bad"));
        expect(refused.status).toBe(401);
        expect(await refused.json()).toMatchObject({
          code: "escalation.invalid_unsubscribe_token",
        });
      }

      const accepted = await post(unsubscribeUrl(id));
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({
        unsubscribed: true,
        conversationId: id,
      });
    });
  });
});
