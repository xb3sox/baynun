/**
 * Issue #236: the public widget / hosted chat endpoints send an explicit
 * allowlist of fields. No staff user id (`senderRef`), token counts,
 * latency, delivery state, raw metadata or model reasoning reaches a visitor.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  conversation,
  message,
  messageSource,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  filterPublicChatStream,
  serializePublicAttachment,
  serializePublicMessage,
} from "../modules/widget/public-serializers";
import { issueVisitorToken } from "../modules/widget/visitor-token";

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.fields-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const MESSAGE_KEYS = [
  "buttons",
  "content",
  "createdAt",
  "id",
  // An AI reply's list or cards (issue #510).
  "interactive",
  "replyTo",
  "senderType",
  "sources",
  // Follow-up replies after an AI answer (issue #101).
  "suggestions",
].sort();
const SOURCE_KEYS = [
  "articlePath",
  "citationIndex",
  "id",
  "pageNumber",
  "quotedContent",
  "similarityScore",
  "sourceName",
].sort();

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));

const keysOf = (value: unknown) =>
  Object.keys(z.record(z.string(), z.unknown()).parse(value)).sort();

async function filterSse(chunks: string[]): Promise<string> {
  const encoder = new TextEncoder();
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(filterPublicChatStream(source)).text();
}

describe("public serializers", () => {
  it("a message keeps only allowlisted fields, nested ones included", () => {
    const out = serializePublicMessage({
      id: "msg_1",
      conversationId: "conv_1",
      senderType: "human",
      senderRef: "staff_user_1",
      content: "Hello",
      deliveryStatus: "sent",
      providerMessageId: "wamid.1",
      metadata: {
        replyTo: "msg_0",
        deliveryError: "internal",
        // A flow reply's quick replies (issue #494): only id and label.
        flow: {
          id: "flow_internal",
          nodeId: "node_internal",
          buttons: [{ id: "b1", label: "Yes", note: "internal" }, { id: 2 }],
        },
        toolCalls: [{ name: "internal" }],
      },
      isRefusal: false,
      promptTokens: 12,
      completionTokens: 34,
      latencyMs: 56,
      deliveryAttempts: 1,
      nextAttemptAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      sources: [
        {
          id: "src_1",
          citationIndex: 1,
          quotedContent: "Quoted",
          similarityScore: 0.9,
          sourceName: "FAQ",
          pageNumber: null,
          articlePath: null,
        },
      ],
      attachments: [
        {
          id: "att_1",
          filename: "photo.png",
          mimeType: "image/png",
          sizeBytes: 10,
          visionSummary: "internal model summary",
          forwardedToChatwootAt: new Date(),
          downloadUrl: "https://files.example.com/photo.png",
        },
      ],
    });

    expect(keysOf(out)).toEqual(MESSAGE_KEYS);
    expect(keysOf(out.sources[0])).toEqual(SOURCE_KEYS);
    expect(out.replyTo).toBe("msg_0");
    expect(out.buttons).toEqual([{ id: "b1", label: "Yes" }]);
    const json = JSON.stringify(out);
    expect(json).not.toContain("staff_user_1");
    expect(json).not.toContain("internal");
  });

  it("an AI reply's choices: buttons for every client, cards for new ones", () => {
    const base: Omit<Parameters<typeof serializePublicMessage>[0], "metadata"> =
      {
        id: "msg_2",
        conversationId: "conv_1",
        senderType: "agent",
        senderRef: null,
        content: "Here are two lamps.",
        deliveryStatus: "sent",
        providerMessageId: null,
        isRefusal: false,
        promptTokens: 1,
        completionTokens: 1,
        latencyMs: 1,
        deliveryAttempts: 0,
        nextAttemptAt: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        sources: [],
        attachments: [],
      };
    const out = serializePublicMessage({
      ...base,
      metadata: {
        interactive: {
          type: "cards",
          items: [
            {
              id: "c1",
              label: "Desk lamp",
              price: "120 SAR",
              imageUrl: "https://cdn.example.com/lamp.png",
              url: "https://shop.example.com/p/lamp",
              note: "internal",
            },
            { id: "c2", label: "Floor lamp", description: "Tall" },
          ],
          internal: true,
        },
      },
    });
    // An older client still shows the choices as quick replies.
    expect(out.buttons).toEqual([
      { id: "c1", label: "Desk lamp" },
      { id: "c2", label: "Floor lamp" },
    ]);
    expect(out.interactive).toEqual({
      type: "cards",
      items: [
        {
          id: "c1",
          label: "Desk lamp",
          price: "120 SAR",
          imageUrl: "https://cdn.example.com/lamp.png",
          url: "https://shop.example.com/p/lamp",
        },
        { id: "c2", label: "Floor lamp", description: "Tall" },
      ],
    });
    expect(JSON.stringify(out)).not.toContain("internal");
    // Plain buttons need nothing more than the quick replies.
    const buttons = serializePublicMessage({
      ...base,
      metadata: {
        interactive: { type: "buttons", items: [{ id: "c1", label: "Yes" }] },
      },
    });
    expect(buttons.buttons).toEqual([{ id: "c1", label: "Yes" }]);
    expect(buttons.interactive).toBeNull();
    expect(
      serializePublicMessage({ ...base, metadata: null }).interactive,
    ).toBeNull();
  });

  it("an upload echoes no hash, model summary or forwarding state", () => {
    const stored = {
      id: "att_1",
      conversationId: "conv_1",
      messageId: null,
      filename: "photo.png",
      mimeType: "image/png",
      sizeBytes: 10,
      sha256: "abc",
      visionSummary: "internal model summary",
      forwardedToChatwootAt: null,
      downloadUrl: "https://files.example.com/photo.png",
      createdAt: new Date(),
    };
    const out = serializePublicAttachment(stored);
    expect(keysOf(out)).toEqual(
      [
        "createdAt",
        "downloadUrl",
        "filename",
        "id",
        "messageId",
        "mimeType",
        "sizeBytes",
      ].sort(),
    );
  });

  it("the chat stream keeps text frames and drops internal ones, across chunk splits", async () => {
    const frames = [
      { type: "start", messageId: "m1", messageMetadata: { cost: 1 } },
      { type: "start-step" },
      { type: "reasoning-start", id: "r1" },
      { type: "reasoning-delta", id: "r1", delta: "SECRET-THOUGHT" },
      { type: "reasoning-end", id: "r1" },
      { type: "source-url", sourceId: "s", url: "https://internal" },
      {
        type: "tool-input-available",
        toolCallId: "t",
        toolName: "x",
        input: {},
      },
      { type: "text-start", id: "t1", providerMetadata: { p: "SECRET-META" } },
      { type: "text-delta", id: "t1", delta: "Hello" },
      { type: "text-end", id: "t1" },
      { type: "message-metadata", messageMetadata: { tokens: 99 } },
      { type: "finish-step" },
      { type: "finish", finishReason: "stop", messageMetadata: { t: 1 } },
    ];
    const sse = `${frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")}data: [DONE]\n\n`;
    // Split mid-frame to prove events are buffered, not parsed per chunk.
    const out = await filterSse([
      sse.slice(0, 37),
      sse.slice(37, 300),
      sse.slice(300),
    ]);

    const kept = out
      .split("\n\n")
      .filter(Boolean)
      .map((event) => event.replace(/^data: /, ""));
    expect(kept).toEqual([
      JSON.stringify({ type: "start", messageId: "m1" }),
      JSON.stringify({ type: "start-step" }),
      JSON.stringify({ type: "text-start", id: "t1" }),
      JSON.stringify({ type: "text-delta", id: "t1", delta: "Hello" }),
      JSON.stringify({ type: "text-end", id: "t1" }),
      JSON.stringify({ type: "finish-step" }),
      JSON.stringify({ type: "finish", finishReason: "stop" }),
      "[DONE]",
    ]);
  });

  it("the chat stream follows SSE framing: multi-line data, CR and CRLF endings", async () => {
    const delta = { type: "text-delta", id: "t1", delta: "Hi" };
    const out = await filterSse([
      // One JSON frame split over two data lines (joined with a newline).
      'data: {"type":"text-delta",\ndata: "id":"t1","delta":"Hi"}\n\n',
      // CR-only and CRLF separators, the CRLF split across chunks.
      `data: ${JSON.stringify(delta)}\r\r`,
      `data: ${JSON.stringify(delta)}\r`,
      "\n\r\n",
      ": keepalive comment\n\n",
      "data: [DONE]\n\n",
    ]);
    expect(out).toBe(
      `${[delta, delta, delta].map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")}data: [DONE]\n\n`,
    );
  });

  it("the chat stream delivers an event as soon as its CR blank line arrives", async () => {
    const encoder = new TextEncoder();
    const delta = { type: "text-delta", id: "t1", delta: "Now" };
    for (const ending of ["\n\r", "\r\r"]) {
      // The upstream stays open: the event must not wait for more bytes.
      const source = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(delta)}${ending}`),
          );
        },
      });
      const reader = filterPublicChatStream(source).getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toBe(
        `data: ${JSON.stringify(delta)}\n\n`,
      );
      await reader.cancel();
    }
  });

  it("the chat stream drops data that is not an allowlisted JSON object", async () => {
    const out = await filterSse([
      'data: ["internal"]\n\n',
      "data:  [DONE] \n\n",
      "data: 42\n\n",
      "data: plain text\n\n",
      'data: {"type":"data-usage","data":{"tokens":9}}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(out).toBe("data: [DONE]\n\n");
  });
});

describe("public widget endpoints return allowlisted fields only", () => {
  let workspaceId = "";
  let agentId = "";
  let conversationId = "";
  let staffUserId = "";
  let agentMessageId = "";
  const visitorId = `vis_fields${RUN_ID}`;
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  const token = () =>
    issueVisitorToken({ workspaceId, agentId, conversationId }, visitorId);

  const call = (path: string, body?: unknown) =>
    appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${conversationId}${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": token(),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );

  beforeAll(async () => {
    const email = `fields-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Fields Owner" },
    });
    staffUserId = signUp.user.id;
    createdUserIds.push(staffUserId);
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, staffUserId));
    const signIn = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const org = await auth.api.createOrganization({
      body: {
        name: `Fields Org ${RUN_ID}`,
        slug: `fields-${RUN_ID}`,
        userId: staffUserId,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    workspaceId = org.id;
    createdOrgIds.push(org.id);

    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${workspaceId}/agents`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie },
        body: JSON.stringify({
          name: "Fields Bot",
          slug: `fields-bot-${RUN_ID}`,
          systemPrompt: "Answer from verified sources only.",
        }),
      },
    );
    if (res.status !== 201) throw new Error(`agent create ${res.status}`);
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await res.json()).agent.id;
    await db
      .update(agent)
      .set({ status: "active" })
      .where(eq(agent.id, agentId));
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });

    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId,
        agentId,
        visitorId,
        channel: "widget",
        status: "human_handling",
        assignedUserId: staffUserId,
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    conversationId = conv.id;

    const [visitorMsg] = await db
      .insert(message)
      .values({
        conversationId,
        senderType: "visitor",
        content: "Where is my order?",
        createdAt: at(1),
      })
      .returning({ id: message.id });
    const [agentMsg] = await db
      .insert(message)
      .values({
        conversationId,
        senderType: "agent",
        content: "Let me check.",
        promptTokens: 321,
        completionTokens: 45,
        latencyMs: 678,
        metadata: { replyTo: visitorMsg?.id, directive: "internal" },
        createdAt: at(2),
      })
      .returning({ id: message.id });
    agentMessageId = agentMsg?.id ?? "";
    await db.insert(messageSource).values({
      messageId: agentMessageId,
      quotedContent: "Orders ship in 2 days.",
      similarityScore: 0.8,
      citationIndex: 1,
    });
    await db.insert(message).values([
      {
        conversationId,
        senderType: "human",
        senderRef: staffUserId,
        content: "I am on it.",
        createdAt: at(3),
      },
      {
        conversationId,
        senderType: "note",
        senderRef: staffUserId,
        content: "Internal: VIP customer",
        createdAt: at(4),
      },
    ]);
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

  it("the chat link's agent adds the business's public name, and nothing else", async () => {
    const read = async (path: string) => {
      const res = await appRouter.request(`${ORIGIN}/api/widget/${path}`, {
        headers: { origin: SITE },
      });
      expect(res.status).toBe(200);
      return z
        .object({ agent: z.record(z.string(), z.unknown()) })
        .parse(await res.json()).agent;
    };
    const embedded = await read(`${agentId}/config`);
    const hosted = await read(
      `by-workspace/fields-${RUN_ID}/fields-bot-${RUN_ID}`,
    );
    expect(hosted).toEqual({
      ...embedded,
      workspaceName: `Fields Org ${RUN_ID}`,
    });
    expect(embedded).not.toHaveProperty("workspaceName");
  });

  it("the messages read (widget and hosted chat) has the exact key set", async () => {
    const res = await call("/messages");
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = z
      .object({
        messages: z.array(
          z.object({
            senderType: z.string(),
            replyTo: z.string().nullable(),
            sources: z.array(z.unknown()),
          }),
        ),
      })
      .parse(JSON.parse(raw));

    expect(keysOf(JSON.parse(raw))).toEqual(
      ["conversationId", "csat", "messages", "status"].sort(),
    );
    expect(body.messages.map((m) => m.senderType)).toEqual([
      "visitor",
      "agent",
      "human",
    ]);
    const rawMessages = z
      .object({ messages: z.array(z.unknown()) })
      .parse(JSON.parse(raw)).messages;
    for (const m of rawMessages) {
      expect(keysOf(m)).toEqual(MESSAGE_KEYS);
    }
    const reply = body.messages[1];
    expect(reply?.replyTo).toEqual(expect.any(String));
    expect(keysOf(reply?.sources[0])).toEqual(SOURCE_KEYS);

    expect(raw).not.toContain(staffUserId);
    expect(raw).not.toContain("Internal: VIP customer");
    expect(raw).not.toContain("internal");
  });

  it("the message feedback write echoes only the visitor's answer", async () => {
    const res = await call(`/messages/${agentMessageId}/feedback`, {
      rating: "up",
    });
    expect(res.status).toBe(200);
    const body = z.object({ feedback: z.unknown() }).parse(await res.json());
    expect(keysOf(body.feedback)).toEqual(
      ["comment", "messageId", "rating"].sort(),
    );
  });

  it("the lead write echoes only what the visitor submitted", async () => {
    const res = await call("/leads", {
      email: `buyer-${RUN_ID}@example.com`,
      name: "Buyer",
    });
    expect(res.status).toBe(201);
    const raw = await res.text();
    const body = z.object({ lead: z.unknown() }).parse(JSON.parse(raw));
    expect(keysOf(body.lead)).toEqual(
      ["company", "email", "id", "name", "phone"].sort(),
    );
    expect(raw).not.toContain(workspaceId);
  });
});
