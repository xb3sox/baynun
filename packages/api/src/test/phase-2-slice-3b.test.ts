import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  dataSource,
  ingestionJob,
  messageAttachment,
  organization,
  toolInvocation,
  user,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";
import { getDeleteUrl } from "@workspace/storage/server";

import { appRouter } from "../index";
import { getWorkspaceQuotaUsage } from "../modules/billing/entitlements";
import { uploadConversationAttachment } from "../modules/chat/attachments";
import {
  createVisitorToken,
  executeConversationEscalation,
  executeGroundedChatTurn,
  getEnrichedConversationMessages,
} from "../modules/chat/service";
import { safeHttpRequest } from "../modules/core/safe-http";
import { createChatwootEscalationAdapter } from "../modules/escalation/chatwoot-adapter";
import { createOpenAIEmbeddingProvider } from "../modules/knowledge/embeddings";
import { agentEmbeddingModel } from "../modules/knowledge/indexer";
import { retrieveWorkspaceChunks } from "../modules/retrieval/retrieval-service";
import {
  approveAndExecuteToolInvocation,
  invokeAgentTool,
} from "../modules/tools/executor";
import {
  executeHttpActionSandboxed,
  renderHttpActionRequest,
} from "../modules/tools/http-action";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
  redactSecretValuesDeep,
} from "../modules/tools/secrets-vault";
import { verifyIssuedVisitorToken } from "../modules/widget/visitor-token";
import { createFakeMcpServer } from "./fake-mcp-server";
import { drainIngestionJobs } from "./knowledge-worker";

import type { SafeHttpRequestDispatchInput } from "../modules/core/safe-http";

const ORIGIN = "http://localhost:3000";
const WIDGET_ORIGIN = "https://widget.partner-test.example";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

// Minimal valid 1x1 transparent PNG
const VALID_PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];
const uploadedAttachmentPaths: string[] = [];

async function signUpAndGetCookie(email: string, name: string) {
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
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
  if (!signInRes.ok) {
    throw new Error(`Sign-in failed for ${email}: ${signInRes.status}`);
  }

  const cookie = signInRes.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  return { userId: signUp.user.id, cookie };
}

describe("Phase 2 Slice 3B: Visitor Attachments, Controlled MCP Tools, HTTP Actions & Follow-Ups", () => {
  let ownerAId = "";
  let ownerACookie = "";
  let adminACookie = "";
  let memberACookie = "";
  let outsiderCookie = "";
  let orgAId = "";
  let orgBId = "";
  let agentAId = "";
  let seededSourceAId = "";

  beforeAll(async () => {
    const ownerA = await signUpAndGetCookie(
      `p2s3b-owner-a-${RUN_ID}@example.com`,
      "Slice3B Owner A",
    );
    ownerAId = ownerA.userId;
    ownerACookie = ownerA.cookie;

    const adminA = await signUpAndGetCookie(
      `p2s3b-admin-a-${RUN_ID}@example.com`,
      "Slice3B Admin A",
    );
    adminACookie = adminA.cookie;

    const memberA = await signUpAndGetCookie(
      `p2s3b-member-a-${RUN_ID}@example.com`,
      "Slice3B Member A",
    );
    memberACookie = memberA.cookie;

    const outsider = await signUpAndGetCookie(
      `p2s3b-outsider-${RUN_ID}@example.com`,
      "Slice3B Outsider",
    );
    outsiderCookie = outsider.cookie;

    const orgA = await auth.api.createOrganization({
      body: {
        name: `Slice3B Org A ${RUN_ID}`,
        slug: `p2s3b-org-a-${RUN_ID}`,
        userId: ownerA.userId,
      },
    });
    if (!orgA) throw new Error("Failed to create Org A");
    orgAId = orgA.id;
    createdOrgIds.push(orgAId);

    const orgB = await auth.api.createOrganization({
      body: {
        name: `Slice3B Org B ${RUN_ID}`,
        slug: `p2s3b-org-b-${RUN_ID}`,
        userId: outsider.userId,
      },
    });
    if (!orgB) throw new Error("Failed to create Org B");
    orgBId = orgB.id;
    createdOrgIds.push(orgBId);

    await auth.api.addMember({
      body: {
        userId: adminA.userId,
        organizationId: orgAId,
        role: "admin",
      },
    });
    await auth.api.addMember({
      body: {
        userId: memberA.userId,
        organizationId: orgAId,
        role: "member",
      },
    });

    const agentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: "Slice3B Support Agent",
          slug: `s3b-agent-${RUN_ID}`,
        }),
      },
    );
    if (agentRes.status !== 201) {
      throw new Error(`Agent creation failed: ${agentRes.status}`);
    }
    agentAId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await agentRes.json()).agent.id;

    // Enable vision on the agent
    const patchRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ visionEnabled: true }),
      },
    );
    if (patchRes.status !== 200) {
      throw new Error(`Agent vision update failed: ${patchRes.status}`);
    }

    // Seed grounded source & allow widget origin & publish active release
    const inlineRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: "slice3b-refund-kb.txt",
          type: "text",
          contentType: "text/plain",
          content:
            "Baynun hardware warranty covers damaged screens when customers attach a photo receipt.",
        }),
      },
    );
    if (inlineRes.status !== 202) {
      throw new Error(`Source queueing failed: ${inlineRes.status}`);
    }
    seededSourceAId = z
      .object({ sourceId: z.string() })
      .parse(await inlineRes.json()).sourceId;
    const [seeded] = await drainIngestionJobs(orgAId);
    if (seeded?.status !== "ready") {
      throw new Error("Source ingestion failed");
    }

    const domainRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/domains`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ domain: "widget.partner-test.example" }),
      },
    );
    if (domainRes.status !== 201) {
      throw new Error(`Domain registration failed: ${domainRes.status}`);
    }

    const releaseRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/releases`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ changelog: "Publish Slice 3B test release" }),
      },
    );
    if (releaseRes.status !== 201) {
      throw new Error(`Release publish failed: ${releaseRes.status}`);
    }
  }, 30_000);

  afterAll(async () => {
    for (const path of uploadedAttachmentPaths) {
      const { url } = await getDeleteUrl({ path });
      await fetch(url, { method: "DELETE" });
    }
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  it("P2-13: enforces MIME sniffing & size limits, stores visitor images in S3, and forwards image binaries to Chatwoot", async () => {
    // 1. Start widget conversation to obtain conversationId + HMAC visitorToken
    const startChatRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
        },
        body: JSON.stringify({
          messages: [
            {
              role: "user",
              content: "My hardware warranty screen is cracked.",
            },
          ],
        }),
      },
    );
    expect(startChatRes.status).toBe(200);
    const convId = startChatRes.headers.get("X-Conversation-Id") ?? "";
    const visitorToken = startChatRes.headers.get("X-Visitor-Token") ?? "";
    expect(convId.length).toBeGreaterThan(0);
    expect(visitorToken.length).toBeGreaterThan(0);
    await startChatRes.text();

    // Create a second conversation for IDOR checks
    const otherChatRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Separate conversation turn." }],
        }),
      },
    );
    expect(otherChatRes.status).toBe(200);
    const otherConvId = otherChatRes.headers.get("X-Conversation-Id") ?? "";
    const otherVisitorToken = otherChatRes.headers.get("X-Visitor-Token") ?? "";
    await otherChatRes.text();

    // 2. Reject spoofed PE executable (.exe with MZ magic disguised as image/png)
    const pePayload = Buffer.concat([
      Buffer.from([0x4d, 0x5a, 0x90, 0x00]),
      Buffer.from("This program cannot be run in DOS mode"),
    ]);
    const peRejectRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          filename: "evil.png",
          contentType: "image/png",
          base64: pePayload.toString("base64"),
        }),
      },
    );
    expect(peRejectRes.status).toBe(415);

    // 3. Reject spoofed ELF executable & SVG script payload
    const elfPayload = Buffer.from([
      0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    const elfRejectRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          filename: "binary.jpg",
          contentType: "image/jpeg",
          base64: elfPayload.toString("base64"),
        }),
      },
    );
    expect(elfRejectRes.status).toBe(415);

    const svgRejectRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          filename: "xss.svg",
          contentType: "image/svg+xml",
          base64: Buffer.from("<svg onload=alert(1)></svg>").toString("base64"),
        }),
      },
    );
    expect(svgRejectRes.status).toBe(415);

    // 4. Reject oversize (> 5MB) PNG payload with 413
    const oversizedPng = Buffer.alloc(5 * 1024 * 1024 + 32, 0x41);
    VALID_PNG_BYTES.copy(oversizedPng, 0);
    const oversizeRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          filename: "huge.png",
          contentType: "image/png",
          base64: oversizedPng.toString("base64"),
        }),
      },
    );
    expect(oversizeRes.status).toBe(413);

    // 5. Reject missing visitor token (401), disallowed origin (403), and cross-tenant outsider (403)
    const noTokenRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
        },
        body: JSON.stringify({
          filename: "receipt.png",
          contentType: "image/png",
          base64: VALID_PNG_BYTES.toString("base64"),
        }),
      },
    );
    expect(noTokenRes.status).toBe(401);

    const badOriginRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://untrusted-site.example",
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          filename: "receipt.png",
          contentType: "image/png",
          base64: VALID_PNG_BYTES.toString("base64"),
        }),
      },
    );
    expect(badOriginRes.status).toBe(403);

    const outsiderListRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/chat/conversations/${convId}/attachments`,
      {
        headers: { origin: ORIGIN, cookie: outsiderCookie },
      },
    );
    expect(outsiderListRes.status).toBe(403);

    // 6. Upload genuine PNG via multipart/form-data to S3 and verify vision summary + audit log
    const multipartForm = new FormData();
    multipartForm.append(
      "file",
      new Blob([new Uint8Array(VALID_PNG_BYTES)], { type: "image/png" }),
      "damage-photo.png",
    );

    const uploadRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      {
        method: "POST",
        headers: {
          origin: WIDGET_ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: multipartForm,
      },
    );
    expect(uploadRes.status).toBe(201);
    const uploadBody = z
      .object({
        attachment: z.object({
          id: z.string(),
          mimeType: z.literal("image/png"),
          sizeBytes: z.number(),
          downloadUrl: z.string().url(),
        }),
      })
      .parse(await uploadRes.json());

    expect(uploadBody.attachment.sizeBytes).toBe(VALID_PNG_BYTES.byteLength);

    const [attRow] = await db
      .select()
      .from(messageAttachment)
      .where(eq(messageAttachment.id, uploadBody.attachment.id))
      .limit(1);
    expect(attRow).toBeDefined();
    // The model's summary is stored, never echoed to the visitor (#236).
    expect(attRow?.visionSummary).toContain("damage-photo.png");
    if (attRow) {
      uploadedAttachmentPaths.push(attRow.storagePath);
    }

    // Confirm real S3 object retrieval matches uploaded PNG bytes
    const s3Download = await fetch(uploadBody.attachment.downloadUrl);
    expect(s3Download.status).toBe(200);
    expect(Buffer.from(await s3Download.arrayBuffer())).toEqual(
      VALID_PNG_BYTES,
    );

    const [attAudit] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgAId),
          eq(auditEvent.action, "conversation.attachment_uploaded"),
          eq(auditEvent.resourceId, uploadBody.attachment.id),
        ),
      )
      .limit(1);
    expect(attAudit).toBeDefined();

    // 7. Block cross-conversation attachment IDOR in chat stream (404)
    const idorStreamRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
          "x-visitor-token": otherVisitorToken,
        },
        body: JSON.stringify({
          conversationId: otherConvId,
          attachmentIds: [uploadBody.attachment.id],
          messages: [{ role: "user", content: "Steal attachment" }],
        }),
      },
    );
    expect(idorStreamRes.status).toBe(404);

    // 8. Link attachment to visitor message cleanly
    const linkedStreamRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          conversationId: convId,
          attachmentIds: [uploadBody.attachment.id],
          messages: [
            {
              role: "user",
              content: "Does hardware warranty cover this photo?",
            },
          ],
        }),
      },
    );
    expect(linkedStreamRes.status).toBe(200);
    await linkedStreamRes.text();

    // Re-linking an already-linked attachment on a subsequent turn returns 409 Conflict
    const relinkRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: WIDGET_ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          conversationId: convId,
          attachmentIds: [uploadBody.attachment.id],
          messages: [{ role: "user", content: "Relink old attachment" }],
        }),
      },
    );
    expect(relinkRes.status).toBe(409);

    // Chunked streaming payload without Content-Length exceeding 7.5MB is rejected with 413
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4 * 1024 * 1024));
        controller.enqueue(new Uint8Array(4 * 1024 * 1024));
        controller.close();
      },
    });
    const chunkedReqInit: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: WIDGET_ORIGIN,
        "x-visitor-token": visitorToken,
      },
      body: chunkedStream,
      duplex: "half",
    };
    const chunkedReq = new Request(
      `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/attachments`,
      chunkedReqInit,
    );
    const chunkedOverRes = await appRouter.fetch(chunkedReq);
    expect(chunkedOverRes.status).toBe(413);

    const quotaAfterAttachment = await getWorkspaceQuotaUsage(orgAId);
    expect(quotaAfterAttachment.storageBytesUsed).toBeGreaterThanOrEqual(
      VALID_PNG_BYTES.byteLength,
    );

    const enriched = await getEnrichedConversationMessages({
      conversationId: convId,
    });
    expect(
      enriched.some((m) =>
        m.attachments.some((a) => a.id === uploadBody.attachment.id),
      ),
    ).toBe(true);

    // 9. Verify image reaches Chatwoot multipart/form-data on escalation AND post-escalation follow-up
    const capturedChatwootRequests: Array<{
      url: string;
      isFormData: boolean;
      attachmentNames: string[];
      attachmentBytes: Buffer[];
    }> = [];

    const mockChatwootFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/contacts")) {
        return new Response(
          JSON.stringify({ payload: { contact: { id: 101 } } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/conversations")) {
        return new Response(JSON.stringify({ id: 505 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/conversations/505/messages")) {
        const attachmentNames: string[] = [];
        const attachmentBytes: Buffer[] = [];
        const isFormData = init?.body instanceof FormData;
        if (init?.body instanceof FormData) {
          for (const entry of init.body.getAll("attachments[]")) {
            if (entry instanceof Blob) {
              const name =
                "name" in entry && typeof entry.name === "string"
                  ? entry.name
                  : "blob";
              attachmentNames.push(name);
              attachmentBytes.push(Buffer.from(await entry.arrayBuffer()));
            }
          }
        }
        capturedChatwootRequests.push({
          url,
          isFormData,
          attachmentNames,
          attachmentBytes,
        });
        return new Response(JSON.stringify({ id: 9001 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const cwAdapter = createChatwootEscalationAdapter({
      liveSyncEnabled: true,
      baseUrl: "https://chatwoot.partner-test.example",
      apiToken: "cw_test_token",
      accountId: "1",
      inboxId: "2",
      availableAgents: 1,
      fetchImpl: mockChatwootFetch,
    });

    await executeConversationEscalation({
      workspaceId: orgAId,
      agentId: agentAId,
      conversationId: convId,
      reason: "user_request",
      visitorEmail: `vis-${RUN_ID}@example.com`,
      chatwootAdapter: cwAdapter,
    });

    const handoffMultipart = capturedChatwootRequests.find((r) => r.isFormData);
    expect(handoffMultipart).toBeDefined();
    expect(handoffMultipart?.attachmentNames[0]).toContain("damage-photo");
    expect(handoffMultipart?.attachmentBytes[0]).toEqual(VALID_PNG_BYTES);

    const [forwardedRow] = await db
      .select({
        forwardedToChatwootAt: messageAttachment.forwardedToChatwootAt,
      })
      .from(messageAttachment)
      .where(eq(messageAttachment.id, uploadBody.attachment.id))
      .limit(1);
    expect(forwardedRow?.forwardedToChatwootAt).not.toBeNull();

    // Post-escalation second upload forwards directly to Chatwoot and turn does NOT duplicate it
    const secondUploaded = await uploadConversationAttachment(
      {
        workspaceId: orgAId,
        agentId: agentAId,
        conversationId: convId,
        conversationStatus: "escalated",
        filename: "second-photo.png",
        claimedContentType: "image/png",
        buffer: VALID_PNG_BYTES,
        visionEnabled: true,
        actorType: "system",
      },
      { chatwootAdapter: cwAdapter },
    );
    const secondAttId = secondUploaded.attachment.id;
    expect(secondUploaded.attachment.forwardedToChatwootAt).not.toBeNull();

    const [attRow2] = await db
      .select()
      .from(messageAttachment)
      .where(eq(messageAttachment.id, secondAttId))
      .limit(1);
    if (attRow2) {
      uploadedAttachmentPaths.push(attRow2.storagePath);
    }

    const multipartCountAfterUpload = capturedChatwootRequests.filter(
      (r) => r.isFormData,
    ).length;
    expect(multipartCountAfterUpload).toBe(2);

    const [foundAgent] = await db
      .select()
      .from(agent)
      .where(and(eq(agent.id, agentAId), eq(agent.workspaceId, orgAId)))
      .limit(1);
    expect(foundAgent).toBeDefined();
    if (!foundAgent) {
      throw new Error("Expected test agent row to exist");
    }

    // The chat service takes its internal token; the widget router swaps the
    // visitor's issued token for it after verifying it.
    const issued = verifyIssuedVisitorToken(
      { workspaceId: orgAId, agentId: agentAId, conversationId: convId },
      visitorToken,
    );
    expect(issued).not.toBeNull();
    const escalTurnRes = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: orgAId,
      visitorId: "vis",
      visitorToken: createVisitorToken(agentAId, convId, issued!.visitorId),
      requireVisitorToken: true,
      channel: "widget",
      conversationId: convId,
      attachmentIds: [secondAttId],
      messages: [{ role: "user", content: "Here is a second angle photo" }],
      chatwootAdapter: cwAdapter,
    });
    expect(escalTurnRes.headers.get("X-Escalated")).toBe("true");
    const multipartCalls = capturedChatwootRequests.filter((r) => r.isFormData);
    expect(multipartCalls.length).toBe(2);
    expect(
      multipartCalls[multipartCalls.length - 1]?.attachmentBytes[0],
    ).toEqual(VALID_PNG_BYTES);
  }, 30_000);

  it("P2-20: enforces Owner-only agent:tools RBAC, Zod validation, disabled-tool blocks, and HITL mutation approval", async () => {
    const mcpSecretPlaintext = `mcp_live_secret_${RUN_ID}_9999`;

    // 1. Admin, Member, and Outsider CANNOT manage secrets (403)
    for (const cookie of [adminACookie, memberACookie, outsiderCookie]) {
      const deniedSecretRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/secrets`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            name: "DENIED_SECRET",
            value: "should-never-save",
          }),
        },
      );
      expect(deniedSecretRes.status).toBe(403);
    }

    // Owner creates workspace secret & never sees ciphertext/plaintext on GET
    const createSecretRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/secrets`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: "MCP_API_KEY",
          value: mcpSecretPlaintext,
          allowedHosts: ["mcp.partner.example"],
        }),
      },
    );
    expect(createSecretRes.status).toBe(201);
    const createdSecretJson = await createSecretRes.text();
    expect(createdSecretJson).not.toContain(mcpSecretPlaintext);
    expect(createdSecretJson).not.toContain("encryptedValue");
    const mcpSecretId = z
      .object({ secret: z.object({ id: z.string(), name: z.string() }) })
      .parse(JSON.parse(createdSecretJson)).secret.id;

    // 2. Admin, Member, and Outsider CANNOT register tools (403)
    const mcpToolBody = {
      name: `refund_ticket_${RUN_ID.toLowerCase()}`,
      displayName: "Issue Refund Ticket",
      description: "Creates or updates a refund ticket in partner MCP server",
      riskLevel: "mutation" as const,
      requiresApproval: false, // server forces true for mutation!
      enabled: false,
      inputSchema: {
        properties: {
          ticketId: { type: "string" as const, required: true, minLength: 3 },
          action: {
            type: "enum" as const,
            required: true,
            enumValues: ["approve", "escalate"],
          },
        },
      },
      config: {
        kind: "mcp" as const,
        serverUrl: "https://mcp.partner.example/rpc",
        toolName: "tickets.mutate",
        allowedHosts: ["mcp.partner.example"],
        secretId: mcpSecretId,
      },
    };

    for (const cookie of [adminACookie, memberACookie, outsiderCookie]) {
      const deniedToolRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie,
          },
          body: JSON.stringify(mcpToolBody),
        },
      );
      expect(deniedToolRes.status).toBe(403);
    }

    const createToolRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify(mcpToolBody),
      },
    );
    expect(createToolRes.status).toBe(201);
    const createdTool = z
      .object({
        tool: z.object({
          id: z.string(),
          enabled: z.boolean(),
          requiresApproval: z.boolean(),
        }),
      })
      .parse(await createToolRes.json()).tool;
    expect(createdTool.enabled).toBe(false);
    expect(createdTool.requiresApproval).toBe(true); // mutation always requires HITL approval

    // Member CAN list tools (read membership)
    const memberListTools = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools`,
      { headers: { origin: ORIGIN, cookie: memberACookie } },
    );
    expect(memberListTools.status).toBe(200);

    // Issue #45: invoking a tool requires agent:tools (Admin / Member: 403,
    // nothing recorded)
    for (const cookie of [adminACookie, memberACookie, outsiderCookie]) {
      const deniedInvokeRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/${createdTool.id}/invoke`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            args: { ticketId: "TCK-100", action: "approve" },
          }),
        },
      );
      expect(deniedInvokeRes.status).toBe(403);
    }
    const deniedInvocations = await db
      .select({ id: toolInvocation.id })
      .from(toolInvocation)
      .where(eq(toolInvocation.toolId, createdTool.id));
    expect(deniedInvocations).toHaveLength(0);

    // 3. Disabled/unapproved tool call is blocked (403) + recorded + audit-logged
    const blockedRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/${createdTool.id}/invoke`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          args: { ticketId: "TCK-101", action: "approve" },
        }),
      },
    );
    expect(blockedRes.status).toBe(403);

    const [blockedRow] = await db
      .select()
      .from(toolInvocation)
      .where(
        and(
          eq(toolInvocation.workspaceId, orgAId),
          eq(toolInvocation.toolId, createdTool.id),
          eq(toolInvocation.status, "blocked"),
        ),
      )
      .limit(1);
    expect(blockedRow).toBeDefined();

    // Owner enables tool
    const enableRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/${createdTool.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ enabled: true }),
      },
    );
    expect(enableRes.status).toBe(200);

    // 4. Strict Zod input validation rejects bad types / unknown keys (422)
    const badArgsRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/${createdTool.id}/invoke`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          args: { ticketId: "T", action: "delete_all", unknownField: 1 },
        }),
      },
    );
    expect(badArgsRes.status).toBe(422);

    // 5. Enabled mutation tool pauses in pending_approval (202); Admin cannot
    // approve (403); the requester cannot approve their own (403); Owner rejects #1
    const pendingRes1 = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/${createdTool.id}/invoke`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          args: { ticketId: "TCK-200", action: "escalate" },
        }),
      },
    );
    expect(pendingRes1.status).toBe(202);
    const inv1Id = z
      .object({
        executed: z.literal(false),
        status: z.literal("pending_approval"),
        invocation: z.object({ id: z.string() }),
      })
      .parse(await pendingRes1.json()).invocation.id;

    const adminApproveRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/invocations/${inv1Id}/approve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: adminACookie,
        },
        body: JSON.stringify({ reason: "Admin should be forbidden" }),
      },
    );
    expect(adminApproveRes.status).toBe(403);

    const selfApproveRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/invocations/${inv1Id}/approve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ reason: "Approving my own request" }),
      },
    );
    expect(selfApproveRes.status).toBe(403);
    expect(
      z.object({ code: z.string() }).parse(await selfApproveRes.json()).code,
    ).toBe("tool.self_approval_forbidden");
    const [stillPending] = await db
      .select({ status: toolInvocation.status })
      .from(toolInvocation)
      .where(eq(toolInvocation.id, inv1Id));
    expect(stillPending?.status).toBe("pending_approval");

    const rejectRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/invocations/${inv1Id}/reject`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ reason: "Not authorized for refund" }),
      },
    );
    expect(rejectRes.status).toBe(200);
    const rejectedStatus = z
      .object({ invocation: z.object({ status: z.literal("rejected") }) })
      .parse(await rejectRes.json()).invocation.status;
    expect(rejectedStatus).toBe("rejected");

    // 6. Pending invocation #2, requested by the agent in a chat turn (no
    // requesting user): Owner approves and the sandbox calls the tool in an
    // MCP session (SDK client, issue #45) with redacted output
    const pending2 = await invokeAgentTool({
      workspaceId: orgAId,
      agentId: agentAId,
      toolId: createdTool.id,
      args: { ticketId: "TCK-300", action: "approve" },
    });
    expect(pending2.status).toBe("pending_approval");
    const inv2Id = pending2.invocation?.id ?? "";

    const mcpServer = createFakeMcpServer({
      onCallTool: (name, args) => ({
        content: [{ type: "text", text: `${name} ${String(args.ticketId)}` }],
        structuredContent: {
          ok: true,
          echoedTokenLeak: `Bearer ${mcpSecretPlaintext}`,
        },
      }),
    });
    const approvedOutcome = await approveAndExecuteToolInvocation(
      {
        workspaceId: orgAId,
        agentId: agentAId,
        invocationId: inv2Id,
        approverUserId: ownerAId,
        reason: "Verified receipt photo",
      },
      { safeHttpDeps: mcpServer.safeHttpDeps },
    );

    expect(approvedOutcome.invocation?.status).toBe("executed");
    expect(mcpServer.requests.map((r) => r.rpcMethod)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      null,
    ]);
    for (const request of mcpServer.requests) {
      expect(request.authorization).toBe(`Bearer ${mcpSecretPlaintext}`);
    }
    expect(JSON.stringify(approvedOutcome.result)).toContain(
      "tickets.mutate TCK-300",
    );
    expect(JSON.stringify(approvedOutcome.result)).not.toContain(
      mcpSecretPlaintext,
    );
    expect(JSON.stringify(approvedOutcome.result)).toContain("[REDACTED]");

    // Double approval attempt must fail cleanly with 409
    const doubleApproveRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/invocations/${inv2Id}/approve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({}),
      },
    );
    expect(doubleApproveRes.status).toBe(409);
  }, 30_000);

  it("P2-21: enforces encrypted vault AAD, HTTP action allowlists/SSRF guards, and executes templated read actions", async () => {
    const httpSecretPlaintext = `http_partner_key_${RUN_ID}_XYZ`;

    // 1. Secrets vault AES-256-GCM AAD tenant isolation check
    const encrypted = encryptWorkspaceSecret(
      orgAId,
      "PARTNER_KEY",
      httpSecretPlaintext,
    );
    expect(decryptWorkspaceSecret(orgAId, "PARTNER_KEY", encrypted)).toBe(
      httpSecretPlaintext,
    );
    expect(() =>
      decryptWorkspaceSecret(orgBId, "PARTNER_KEY", encrypted),
    ).toThrow(/Failed to decrypt/i);

    const secretCreateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/secrets`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: "PARTNER_KEY",
          value: httpSecretPlaintext,
          allowedHosts: ["api.partner.example"],
        }),
      },
    );
    expect(secretCreateRes.status).toBe(201);

    // Cross-tenant secret reference rejected (404)
    const [foreignSecret] = await db
      .insert(workspaceSecret)
      .values({
        workspaceId: orgBId,
        name: "FOREIGN_KEY",
        encryptedValue: encryptWorkspaceSecret(
          orgBId,
          "FOREIGN_KEY",
          "secret-b",
        ),
      })
      .returning({ id: workspaceSecret.id });

    const crossSecretToolRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: `cross_secret_${RUN_ID.toLowerCase()}`,
          displayName: "Cross Secret Attempt",
          description: "Should fail",
          riskLevel: "read",
          requiresApproval: false,
          enabled: true,
          inputSchema: {
            properties: { orderId: { type: "string", required: true } },
          },
          config: {
            kind: "http_action",
            method: "GET",
            urlTemplate: "https://api.partner.example/orders/{{orderId}}",
            allowedHosts: ["api.partner.example"],
            secretId: foreignSecret?.id,
          },
        }),
      },
    );
    expect(crossSecretToolRes.status).toBe(404);

    // 2. Reject wildcard *, non-HTTPS, IP allowlists, and non-allowlisted host
    const invalidHttpToolSpecs = [
      {
        expectedStatus: 422,
        allowedHosts: ["*"],
        urlTemplate: "https://api.partner.example/orders/{{orderId}}",
      },
      {
        expectedStatus: 422,
        allowedHosts: ["169.254.169.254"],
        urlTemplate: "https://169.254.169.254/latest/meta-data/{{orderId}}",
      },
      {
        expectedStatus: 422,
        allowedHosts: ["api.partner.example"],
        urlTemplate: "http://api.partner.example/orders/{{orderId}}",
      },
      {
        expectedStatus: 422,
        allowedHosts: ["api.partner.example"],
        urlTemplate: "https://{{orderId}}/orders",
      },
      {
        expectedStatus: 403,
        allowedHosts: ["api.partner.example"],
        urlTemplate: "https://evil.other.example/orders/{{orderId}}",
      },
    ];

    for (let i = 0; i < invalidHttpToolSpecs.length; i++) {
      const spec = invalidHttpToolSpecs[i];
      if (!spec) continue;
      const res = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            name: `bad_http_${i}_${RUN_ID.toLowerCase()}`,
            displayName: "Invalid HTTP Tool",
            description: "Validation rejection probe",
            riskLevel: "read",
            requiresApproval: false,
            enabled: true,
            inputSchema: {
              properties: { orderId: { type: "string", required: true } },
            },
            config: {
              kind: "http_action",
              method: "GET",
              urlTemplate: spec.urlTemplate,
              allowedHosts: spec.allowedHosts,
            },
          }),
        },
      );
      expect(res.status).toBe(spec.expectedStatus);
    }

    // 3. Create valid enabled read-only HTTP action with secret header injection
    const validHttpRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: `order_lookup_${RUN_ID.toLowerCase()}`,
          displayName: "Partner Order Lookup",
          description: "Fetches partner order details via HTTPS template",
          riskLevel: "read",
          requiresApproval: false,
          enabled: true,
          inputSchema: {
            properties: { orderId: { type: "string", required: true } },
          },
          config: {
            kind: "http_action",
            method: "GET",
            urlTemplate: "https://api.partner.example/orders/{{orderId}}",
            allowedHosts: ["api.partner.example"],
            headers: {
              "X-Partner-Key": "{{secret:PARTNER_KEY}}",
            },
          },
        }),
      },
    );
    expect(validHttpRes.status).toBe(201);
    const httpToolId = z
      .object({ tool: z.object({ id: z.string() }) })
      .parse(await validHttpRes.json()).tool.id;

    const capturedHttpReqs: SafeHttpRequestDispatchInput[] = [];
    const execOutcome = await invokeAgentTool(
      {
        workspaceId: orgAId,
        agentId: agentAId,
        toolId: httpToolId,
        args: { orderId: "ord/999?admin=true" },
        requestedByUserId: ownerAId,
      },
      {
        safeHttpDeps: {
          resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
          requestImpl: async (req) => {
            capturedHttpReqs.push(req);
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              bodyBuffer: Buffer.from(
                JSON.stringify({
                  orderStatus: "shipped",
                  leakedKey: httpSecretPlaintext,
                }),
                "utf8",
              ),
            };
          },
        },
      },
    );

    expect(execOutcome.executed).toBe(true);
    const capturedHttpReq = capturedHttpReqs[0];
    expect(capturedHttpReq?.url.toString()).toBe(
      "https://api.partner.example/orders/ord%2F999%3Fadmin%3Dtrue",
    );
    expect(capturedHttpReq?.headers["x-partner-key"]).toBe(httpSecretPlaintext);
    expect(JSON.stringify(execOutcome.result)).toContain("shipped");
    expect(JSON.stringify(execOutcome.result)).not.toContain(
      httpSecretPlaintext,
    );
    expect(JSON.stringify(execOutcome.result)).toContain("[REDACTED]");

    // 4. Runtime sandbox blocks non-allowlisted hosts & IMDS DNS resolution with 0 outbound calls
    let outboundDispatchCount = 0;
    await expect(
      executeHttpActionSandboxed(
        {
          config: {
            kind: "http_action",
            method: "GET",
            urlTemplate: "https://evil.non-allowlisted.example/steal",
            allowedHosts: ["api.partner.example"],
          },
          args: {},
          secretMap: new Map(),
          secretsToRedact: [],
        },
        {
          safeHttpDeps: {
            resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
            requestImpl: async () => {
              outboundDispatchCount += 1;
              return { status: 200, headers: {}, bodyBuffer: Buffer.alloc(0) };
            },
          },
        },
      ),
    ).rejects.toThrow(/allowlisted/i);

    await expect(
      safeHttpRequest(
        {
          url: "https://api.partner.example/check",
          requireHttps: true,
          allowedHosts: ["api.partner.example"],
        },
        {
          resolveDns: async () => [{ address: "169.254.169.254", family: 4 }],
          requestImpl: async () => {
            outboundDispatchCount += 1;
            return { status: 200, headers: {}, bodyBuffer: Buffer.alloc(0) };
          },
        },
      ),
    ).rejects.toThrow(/private or reserved/i);
    expect(outboundDispatchCount).toBe(0);
  }, 30_000);

  it("Follow-ups: resync over-quota leaves 0 orphaned jobs, crawl fails fast on full storage, safeHttpRequest strips mixed-case POST headers, and retrieval resolves active embedding model", async () => {
    // 1. Mixed-case Content-Type / Content-Length stripped on 302 method downgrade
    let hop2Headers: Record<string, string> = {};
    let hop2Method = "";
    let hop2Body: string | undefined;
    await safeHttpRequest(
      {
        url: "https://redirect.partner-test.example/submit",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": "14",
        },
        body: '{"ok":true}',
      },
      {
        resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
        requestImpl: async (req) => {
          if (req.url.pathname === "/submit") {
            return {
              status: 302,
              headers: {
                location: "https://redirect.partner-test.example/done",
              },
              bodyBuffer: Buffer.alloc(0),
            };
          }
          hop2Headers = { ...req.headers };
          hop2Method = req.method;
          hop2Body = req.body;
          return {
            status: 200,
            headers: { "content-type": "text/plain" },
            bodyBuffer: Buffer.from("done"),
          };
        },
      },
    );
    expect(hop2Method).toBe("GET");
    expect(hop2Body).toBeUndefined();
    expect(
      Object.keys(hop2Headers).some(
        (k) =>
          k.toLowerCase() === "content-type" ||
          k.toLowerCase() === "content-length",
      ),
    ).toBe(false);

    // 2. Migrate orgA source (offline: the lexical model) -> retrieval picks up active model automatically
    const migrateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/sources/migrate-embeddings`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          targetModel: "deterministic-test-1536",
          targetDimensions: 1536,
        }),
      },
    );
    expect(migrateRes.status).toBe(202);
    expect(await drainIngestionJobs(orgAId)).toMatchObject([
      { sourceId: null, status: "ready" },
    ]);

    const [migratedSourceRow] = await db
      .select({ embeddingModel: dataSource.embeddingModel })
      .from(dataSource)
      .where(eq(dataSource.id, seededSourceAId))
      .limit(1);
    expect(migratedSourceRow?.embeddingModel).toBe("deterministic-test-1536");

    const retrieved = await retrieveWorkspaceChunks({
      workspaceId: orgAId,
      agentId: agentAId,
      query: "hardware warranty screen receipt",
    });
    expect(retrieved.chunks.length).toBeGreaterThanOrEqual(1);

    // New sources inherit the agent's embedding model (issue #199); a ready
    // source without chunks holds no vectors and neither sets the model nor
    // blocks retrieval.
    await db.insert(dataSource).values({
      id: generateId(),
      workspaceId: orgAId,
      agentId: agentAId,
      type: "text",
      name: "empty-large.txt",
      status: "ready",
      contentHash: `empty_large_${RUN_ID}`,
      embeddingModel: "text-embedding-3-large",
      totalChunks: 0,
    });
    expect(await agentEmbeddingModel(orgAId, agentAId)).toBe(
      "deterministic-test-1536",
    );
    const stillRetrieved = await retrieveWorkspaceChunks({
      workspaceId: orgAId,
      agentId: agentAId,
      query: "hardware warranty screen receipt",
    });
    expect(stillRetrieved.chunks.length).toBeGreaterThanOrEqual(1);

    // 3. Over-quota resync (402) does NOT leave orphaned 'processing' ingestionJob & crawl fails fast with 402
    const orgQuota = await auth.api.createOrganization({
      body: {
        name: `Quota Resync Org ${RUN_ID}`,
        slug: `quota-resync-${RUN_ID}`,
        userId: ownerAId,
      },
    });
    if (!orgQuota) throw new Error("Failed to create quota follow-up org");
    createdOrgIds.push(orgQuota.id);
    // This case tests the free storage limit: no trial (#71).
    await db
      .update(organization)
      .set({ trialEndsAt: null })
      .where(eq(organization.id, orgQuota.id));

    const qAgentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgQuota.id}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: "FollowUp Quota Agent",
          slug: `fq-agent-${RUN_ID}`,
        }),
      },
    );
    expect(qAgentRes.status).toBe(201);
    const qAgentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await qAgentRes.json()).agent.id;

    const padSourceId = generateId();
    const qSourceId = generateId();
    await db.insert(dataSource).values([
      {
        id: padSourceId,
        workspaceId: orgQuota.id,
        agentId: qAgentId,
        type: "file",
        name: "large-pad.pdf",
        status: "ready",
        contentHash: `pad_hash_${RUN_ID}`,
        metadata: { sizeBytes: 26_210_000 },
      },
      {
        id: qSourceId,
        workspaceId: orgQuota.id,
        agentId: qAgentId,
        type: "text",
        name: "small-resync.txt",
        status: "ready",
        contentHash: `old_hash_${RUN_ID}`,
        metadata: { sizeBytes: 100 },
      },
    ]);

    const overResyncRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgQuota.id}/agents/${qAgentId}/sources/${qSourceId}/resync`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          content: "Updated content exceeding FREE 25MB plan quota ".repeat(
            250,
          ),
        }),
      },
    );
    expect(overResyncRes.status).toBe(402);

    const orphanedJobs = await db
      .select({ id: ingestionJob.id, status: ingestionJob.status })
      .from(ingestionJob)
      .where(
        and(
          eq(ingestionJob.workspaceId, orgQuota.id),
          eq(ingestionJob.sourceId, qSourceId),
        ),
      );
    expect(orphanedJobs.length).toBe(0);

    // Pre-crawl fails fast with 402 when storage is already full
    const fullSourceId = generateId();
    await db.insert(dataSource).values({
      id: fullSourceId,
      workspaceId: orgQuota.id,
      agentId: qAgentId,
      type: "text",
      name: "extra-pad.txt",
      status: "ready",
      contentHash: `pad_${RUN_ID}`,
      metadata: { sizeBytes: 10_000 },
    });
    const overCrawlRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgQuota.id}/agents/${qAgentId}/sources/crawl`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ url: "https://example.org/docs" }),
      },
    );
    expect(overCrawlRes.status).toBe(402);
  }, 30_000);

  it("Hardening regressions: depth-40 secret redaction, OpenAI 3-large dimensions passthrough, dot-segment blocking, secret rotation/deletion & atomic tool block on disable", async () => {
    // 1. OpenAI embedding provider passes 1536 dimensions for text-embedding-3-large when omitted & omits for ada-002
    const seenEmbedCalls: Array<{
      providerOptions?: { openai: { dimensions: number } };
    }> = [];
    const mockVec1536 = Array.from({ length: 1536 }, () => 0.01);

    const largeEmbedder = createOpenAIEmbeddingProvider(
      "text-embedding-3-large",
      1536,
      {
        embedManyFn: async (opts) => {
          seenEmbedCalls.push({ providerOptions: opts.providerOptions });
          return { embeddings: [mockVec1536], usage: { tokens: 5 } };
        },
      },
    );
    await largeEmbedder.generateEmbeddings({
      workspaceId: orgAId,
      texts: ["migrated query"],
      model: "text-embedding-3-large",
    });
    expect(seenEmbedCalls[0]?.providerOptions?.openai.dimensions).toBe(1536);

    const adaEmbedder = createOpenAIEmbeddingProvider(
      "text-embedding-ada-002",
      1536,
      {
        embedManyFn: async (opts) => {
          seenEmbedCalls.push({ providerOptions: opts.providerOptions });
          return { embeddings: [mockVec1536], usage: { tokens: 5 } };
        },
      },
    );
    await adaEmbedder.generateEmbeddings({
      workspaceId: orgAId,
      texts: ["ada query"],
      model: "text-embedding-ada-002",
    });
    expect(seenEmbedCalls[1]?.providerOptions).toBeUndefined();

    const mismatchEmbedder = createOpenAIEmbeddingProvider(
      "text-embedding-3-large",
      1536,
      {
        embedManyFn: async () => ({
          embeddings: [Array.from({ length: 3072 }, () => 0.01)],
          usage: { tokens: 5 },
        }),
      },
    );
    await expect(
      mismatchEmbedder.generateEmbeddings({
        workspaceId: orgAId,
        texts: ["bad dim response"],
        model: "text-embedding-3-large",
      }),
    ).rejects.toThrow("Embedding dimension mismatch");

    // 2. redactSecretValuesDeep redacts depth-40 nested secrets, keys containing secrets & ignores __proto__
    const leakToken = `deep_secret_${RUN_ID}_ABCDEF`;
    let deepNode: Record<string, unknown> = { secret: leakToken };
    for (let d = 0; d < 40; d++) {
      deepNode = { nested: deepNode };
    }
    const objWithKeyLeak: unknown = JSON.parse(
      `{"${leakToken}_key": "ok", "__proto__": {"polluted": true}, "deep": ${JSON.stringify(deepNode)}}`,
    );
    const sanitizedDeep = redactSecretValuesDeep(objWithKeyLeak, [leakToken]);
    expect(JSON.stringify(sanitizedDeep)).not.toContain(leakToken);
    expect(JSON.stringify(sanitizedDeep)).toContain("[REDACTED_MAX_DEPTH]");
    expect(Object.prototype.hasOwnProperty.call({}, "polluted")).toBe(false);
    expect("polluted" in Object.prototype).toBe(false);

    // 3. Reject "." and ".." path traversal in URL parameters
    expect(() =>
      renderHttpActionRequest({
        config: {
          kind: "http_action",
          method: "GET",
          urlTemplate:
            "https://api.partner.example/v1/orders/{{orderId}}/status",
          allowedHosts: ["api.partner.example"],
        },
        args: { orderId: ".." },
        secretMap: new Map(),
      }),
    ).toThrow(/Dot path segments/i);

    await expect(
      executeHttpActionSandboxed({
        config: {
          kind: "http_action",
          method: "GET",
          urlTemplate:
            "https://api.partner.example/v1/orders/{{orderId}}/status",
          allowedHosts: ["api.partner.example"],
        },
        args: { orderId: "." },
        secretMap: new Map(),
        secretsToRedact: [],
      }),
    ).rejects.toThrow(/Dot path segments/i);

    // 4. Reject control characters & short secrets; rotate & delete secret cleanly
    for (const badVal of ["short", "line1\r\nInjected: bad"]) {
      const badSecRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/secrets`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            name: `BAD_SEC_${RUN_ID.toUpperCase()}`,
            value: badVal,
          }),
        },
      );
      expect(badSecRes.status).toBe(422);
    }

    const tempSecretRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/secrets`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: `ROTATE_KEY_${RUN_ID.toUpperCase()}`,
          value: "initial-secret-value-1234",
        }),
      },
    );
    expect(tempSecretRes.status).toBe(201);
    const tempSecretId = z
      .object({ secret: z.object({ id: z.string() }) })
      .parse(await tempSecretRes.json()).secret.id;

    const rotateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/secrets/${tempSecretId}`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ value: "rotated-secret-value-5678" }),
      },
    );
    expect(rotateRes.status).toBe(200);
    const rotatedKeyVersion = z
      .object({ secret: z.object({ keyVersion: z.number() }) })
      .parse(await rotateRes.json()).secret.keyVersion;
    expect(rotatedKeyVersion).toBe(2);

    const delSecretRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/secrets/${tempSecretId}`,
      {
        method: "DELETE",
        headers: { origin: ORIGIN, cookie: ownerACookie },
      },
    );
    expect(delSecretRes.status).toBe(200);

    // 5. Disabling a tool after queueing pending_approval atomically blocks on approve (403 -> status=blocked) & DELETE tool works
    const mutHttpRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          name: `disable_race_${RUN_ID.toLowerCase()}`,
          displayName: "Disable Race Check",
          description:
            "Mutation tool used to verify disable-before-approve guard",
          riskLevel: "mutation",
          requiresApproval: true,
          enabled: true,
          inputSchema: {
            properties: { orderId: { type: "string", required: true } },
          },
          config: {
            kind: "http_action",
            method: "POST",
            urlTemplate:
              "https://api.partner.example/orders/{{orderId}}/cancel",
            allowedHosts: ["api.partner.example"],
          },
        }),
      },
    );
    expect(mutHttpRes.status).toBe(201);
    const mutToolId = z
      .object({ tool: z.object({ id: z.string() }) })
      .parse(await mutHttpRes.json()).tool.id;

    // Requested by the agent in a chat turn (issue #45: no requesting user).
    const pending = await invokeAgentTool({
      workspaceId: orgAId,
      agentId: agentAId,
      toolId: mutToolId,
      args: { orderId: "ORD-RACE-1" },
    });
    expect(pending.status).toBe("pending_approval");
    const raceInvId = pending.invocation?.id ?? "";

    const disableRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/${mutToolId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(disableRes.status).toBe(200);

    const approveDisabledRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/invocations/${raceInvId}/approve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({}),
      },
    );
    expect(approveDisabledRes.status).toBe(403);

    const [blockedInvRow] = await db
      .select({ status: toolInvocation.status })
      .from(toolInvocation)
      .where(eq(toolInvocation.id, raceInvId))
      .limit(1);
    expect(blockedInvRow?.status).toBe("blocked");

    const delToolRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/tools/${mutToolId}`,
      {
        method: "DELETE",
        headers: { origin: ORIGIN, cookie: ownerACookie },
      },
    );
    expect(delToolRes.status).toBe(200);
  }, 30_000);
});
