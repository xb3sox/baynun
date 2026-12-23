/**
 * Issue #520: a workspace publishes chosen knowledge (pasted articles and
 * Q&A sets) as a public help center. Only published, ready content of the
 * addressed workspace is ever served or searched; publishing is an admin
 * action scoped to the workspace and agent in the path.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent as agentTable,
  conversation,
  customer,
  dataSource,
  documentChunk,
  message,
  messageSource,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { getEnrichedConversationMessages } from "../modules/chat/service";
import { serializePublicMessage } from "../modules/widget/public-serializers";
import { drainIngestionJobs } from "./knowledge-worker";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

const RETURN_POLICY =
  "Refunds are accepted within 14 days with the receipt.\n\nيمكن الاسترجاع خلال أربعة عشر يوما مع الفاتورة.";
const INTERNAL_NOTES =
  "Refund exceptions for VIP customers: secretinternaltoken applies.";
const FOREIGN_POLICY = "Refund rules of the other shop: foreigntenanttoken.";

const publishResponseSchema = z.object({
  source: z.object({
    id: z.string(),
    publicSlug: z.string().nullable(),
    publishedAt: z.string().nullable(),
  }),
});

const indexSchema = z.object({
  workspace: z.object({ name: z.string(), slug: z.string() }),
  articles: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      kind: z.enum(["article", "qa"]),
      updatedAt: z.string(),
    }),
  ),
  results: z
    .array(
      z.object({
        slug: z.string(),
        title: z.string(),
        kind: z.enum(["article", "qa"]),
        excerpt: z.string(),
      }),
    )
    .nullable(),
});

const articleSchema = z.object({
  workspace: z.object({ name: z.string(), slug: z.string() }),
  article: z.object({
    slug: z.string(),
    title: z.string(),
    kind: z.enum(["article", "qa"]),
    updatedAt: z.string(),
    body: z.string().nullable(),
    pairs: z.array(z.object({ question: z.string(), answer: z.string() })),
  }),
});

async function signIn(label: string): Promise<{ id: string; cookie: string }> {
  const email = `help-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: `Help ${label}` },
  });
  createdUserIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

const call = (
  cookie: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) =>
  appRouter.request(`${ORIGIN}/api/organizations${path}`, {
    method: init.method ?? "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
    body: init.method === "GET" ? undefined : JSON.stringify(init.body ?? {}),
  });

/** A public, anonymous read of the help center (no cookie). */
const publicGet = (path: string) =>
  appRouter.request(`${ORIGIN}/api/help${path}`, { method: "GET" });

async function createWorkspace(
  label: string,
  owner: { id: string; cookie: string },
): Promise<{ orgId: string; slug: string; agentId: string }> {
  const slug = `help-${label}-${RUN_ID}`;
  const org = await auth.api.createOrganization({
    body: { name: `Help ${label} ${RUN_ID}`, slug, userId: owner.id },
  });
  if (!org) throw new Error("Failed to create organization");
  createdOrgIds.push(org.id);
  const created = await call(owner.cookie, `/${org.id}/agents`, {
    body: { name: `Help agent ${label}`, language: "en" },
  });
  if (created.status !== 201) throw new Error("Failed to create agent");
  const agentId = z
    .object({ agent: z.object({ id: z.string() }) })
    .parse(await created.json()).agent.id;
  return { orgId: org.id, slug, agentId };
}

async function addInline(
  cookie: string,
  ws: { orgId: string; agentId: string },
  input: { name: string; type: "text" | "qa"; content: string },
): Promise<string> {
  const res = await call(
    cookie,
    `/${ws.orgId}/agents/${ws.agentId}/sources/inline`,
    {
      body: {
        ...input,
        contentType:
          input.type === "qa" ? "application/x-qa+json" : "text/plain",
      },
    },
  );
  expect(res.status).toBe(202);
  return z.object({ sourceId: z.string() }).parse(await res.json()).sourceId;
}

const publish = (
  cookie: string,
  ws: { orgId: string; agentId: string },
  sourceId: string,
  body: { published: boolean; slug?: string },
) =>
  call(
    cookie,
    `/${ws.orgId}/agents/${ws.agentId}/sources/${sourceId}/publish`,
    { method: "PATCH", body },
  );

describe("help center: publishing and the public portal", () => {
  let owner = { id: "", cookie: "" };
  let member = { id: "", cookie: "" };
  let otherOwner = { id: "", cookie: "" };
  let wsA = { orgId: "", slug: "", agentId: "" };
  let wsB = { orgId: "", slug: "", agentId: "" };
  let wsEmpty = { orgId: "", slug: "", agentId: "" };
  let articleId = "";
  let faqId = "";
  let notesId = "";
  let foreignId = "";

  beforeAll(async () => {
    owner = await signIn("owner");
    member = await signIn("member");
    otherOwner = await signIn("other");
    wsA = await createWorkspace("a", owner);
    wsB = await createWorkspace("b", otherOwner);
    wsEmpty = await createWorkspace("empty", owner);
    await auth.api.addMember({
      body: { userId: member.id, organizationId: wsA.orgId, role: "member" },
    });

    articleId = await addInline(owner.cookie, wsA, {
      name: "Return policy",
      type: "text",
      content: RETURN_POLICY,
    });
    faqId = await addInline(owner.cookie, wsA, {
      name: "Shipping FAQ",
      type: "qa",
      content: JSON.stringify([
        {
          question: "How long does shipping take?",
          answer: "Two to three days",
        },
        { question: "هل التوصيل مجاني؟", answer: "نعم داخل الرياض" },
      ]),
    });
    notesId = await addInline(owner.cookie, wsA, {
      name: "Internal notes",
      type: "text",
      content: INTERNAL_NOTES,
    });
    foreignId = await addInline(otherOwner.cookie, wsB, {
      name: "Other shop policy",
      type: "text",
      content: FOREIGN_POLICY,
    });
    for (const ws of [wsA, wsB]) {
      for (const outcome of await drainIngestionJobs(ws.orgId)) {
        if (outcome.status !== "ready") {
          throw new Error(`source not indexed: ${JSON.stringify(outcome)}`);
        }
      }
    }
  }, 60_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(agentTable)
        .where(inArray(agentTable.workspaceId, createdOrgIds));
      await db
        .delete(customer)
        .where(inArray(customer.referenceId, createdOrgIds));
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  it("the owner publishes an article and a Q&A set; a member cannot", async () => {
    const refused = await publish(member.cookie, wsA, articleId, {
      published: true,
    });
    expect(refused.status).toBe(403);

    const article = await publish(owner.cookie, wsA, articleId, {
      published: true,
      slug: "Return-Policy",
    });
    expect(article.status).toBe(200);
    const published = publishResponseSchema.parse(await article.json()).source;
    expect(published.publicSlug).toBe("return-policy");
    expect(published.publishedAt).not.toBeNull();

    // Without a slug, one is made from the name.
    const faq = await publish(owner.cookie, wsA, faqId, { published: true });
    expect(faq.status).toBe(200);
    expect(
      publishResponseSchema.parse(await faq.json()).source.publicSlug,
    ).toBe("shipping-faq");

    const foreign = await publish(otherOwner.cookie, wsB, foreignId, {
      published: true,
      slug: "other-policy",
    });
    expect(foreign.status).toBe(200);

    // The source list tells the dashboard what can be published.
    const list = await call(
      owner.cookie,
      `/${wsA.orgId}/agents/${wsA.agentId}/sources`,
      { method: "GET" },
    );
    const sources = z
      .object({
        sources: z.array(
          z
            .object({
              id: z.string(),
              publishable: z.boolean(),
              publicSlug: z.string().nullable(),
            })
            .loose(),
        ),
      })
      .parse(await list.json()).sources;
    expect(sources.every((source) => !("articleBody" in source))).toBe(true);
    expect(sources.find((s) => s.id === articleId)).toMatchObject({
      publishable: true,
      publicSlug: "return-policy",
    });
  });

  it("a slug already used in the workspace is refused", async () => {
    const res = await publish(owner.cookie, wsA, notesId, {
      published: true,
      slug: "return-policy",
    });
    expect(res.status).toBe(409);
    const [row] = await db
      .select({ publishedAt: dataSource.publishedAt })
      .from(dataSource)
      .where(eq(dataSource.id, notesId));
    expect(row?.publishedAt).toBeNull();
  });

  it("another workspace's source cannot be published through this one (IDOR)", async () => {
    const [before] = await db
      .select()
      .from(dataSource)
      .where(eq(dataSource.id, foreignId));

    const viaOwnPath = await publish(owner.cookie, wsA, foreignId, {
      published: false,
    });
    expect(viaOwnPath.status).toBe(404);
    const viaForeignAgent = await publish(
      owner.cookie,
      { orgId: wsA.orgId, agentId: wsB.agentId },
      foreignId,
      { published: false },
    );
    expect(viaForeignAgent.status).toBe(404);
    const viaForeignOrg = await publish(owner.cookie, wsB, foreignId, {
      published: false,
    });
    expect(viaForeignOrg.status).toBe(403);

    const [after] = await db
      .select()
      .from(dataSource)
      .where(eq(dataSource.id, foreignId));
    expect(after?.publishedAt).toEqual(before?.publishedAt);
    expect(after?.publicSlug).toBe("other-policy");
  });

  it("a text source with no kept article text cannot be published", async () => {
    const [legacy] = await db
      .insert(dataSource)
      .values({
        workspaceId: wsA.orgId,
        agentId: wsA.agentId,
        type: "text",
        name: "Older pasted text",
        status: "ready",
        contentHash: `legacy-${RUN_ID}`,
      })
      .returning({ id: dataSource.id });
    if (!legacy) throw new Error("insert failed");
    const res = await publish(owner.cookie, wsA, legacy.id, {
      published: true,
    });
    expect(res.status).toBe(409);
  });

  it("the public index lists only this workspace's published items", async () => {
    const res = await publicGet(`/${wsA.slug}`);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = indexSchema.parse(JSON.parse(raw));
    expect(body.workspace.slug).toBe(wsA.slug);
    expect(body.articles.map((a) => [a.slug, a.kind])).toEqual([
      ["return-policy", "article"],
      ["shipping-faq", "qa"],
    ]);
    expect(body.results).toBeNull();
    expect(raw).not.toContain("Internal notes");
    expect(raw).not.toContain("other-policy");
    expect(raw).not.toContain(wsA.orgId);
  });

  it("an unknown workspace, or one with nothing published, is not found", async () => {
    expect((await publicGet(`/${wsEmpty.slug}`)).status).toBe(404);
    expect((await publicGet(`/missing-${RUN_ID}`)).status).toBe(404);
    expect(
      (await publicGet(`/${wsEmpty.slug}/articles/return-policy`)).status,
    ).toBe(404);
  });

  it("offers only the published support agent of this help center", async () => {
    const article = `/${wsA.slug}/articles/return-policy`;
    const missing = "?q=nomatchingcontent";
    expect(await (await publicGet(article)).json()).toMatchObject({
      supportSlug: null,
    });
    const release = await call(
      owner.cookie,
      `/${wsA.orgId}/agents/${wsA.agentId}/releases`,
      { body: {} },
    );
    expect(release.status).toBe(201);
    const [published] = await db
      .select({ slug: agentTable.slug })
      .from(agentTable)
      .where(eq(agentTable.id, wsA.agentId));
    if (!published) throw new Error("missing help agent");
    for (const path of [article, `/${wsA.slug}${missing}`]) {
      expect(await (await publicGet(path)).json()).toMatchObject({
        supportSlug: published.slug,
      });
    }
    for (const path of [`/${wsB.slug}${missing}`, `/${wsA.slug}?q=refunds`]) {
      expect(await (await publicGet(path)).json()).toMatchObject({
        supportSlug: null,
      });
    }
  });

  it("serves a published article's text and a Q&A set's pairs", async () => {
    const article = await publicGet(`/${wsA.slug}/articles/return-policy`);
    expect(article.status).toBe(200);
    expect(articleSchema.parse(await article.json()).article).toMatchObject({
      slug: "return-policy",
      title: "Return policy",
      kind: "article",
      body: RETURN_POLICY,
      pairs: [],
    });

    const faq = await publicGet(`/${wsA.slug}/articles/shipping-faq`);
    expect(faq.status).toBe(200);
    expect(articleSchema.parse(await faq.json()).article).toMatchObject({
      kind: "qa",
      body: null,
      pairs: [
        {
          question: "How long does shipping take?",
          answer: "Two to three days",
        },
        { question: "هل التوصيل مجاني؟", answer: "نعم داخل الرياض" },
      ],
    });

    // Arabic slugs are kept and read back.
    const arabic = await publish(owner.cookie, wsA, faqId, {
      published: true,
      slug: "الشحن",
    });
    expect(arabic.status).toBe(200);
    expect(
      (await publicGet(`/${wsA.slug}/articles/${encodeURIComponent("الشحن")}`))
        .status,
    ).toBe(200);
    await publish(owner.cookie, wsA, faqId, {
      published: true,
      slug: "shipping-faq",
    });
  });

  it("unpublished and other workspaces' articles read as not found", async () => {
    // Published once, then taken down: its slug stays reserved but hidden.
    expect(
      (
        await publish(owner.cookie, wsA, notesId, {
          published: true,
          slug: "internal-notes",
        })
      ).status,
    ).toBe(200);
    expect(
      (await publicGet(`/${wsA.slug}/articles/internal-notes`)).status,
    ).toBe(200);
    expect(
      (await publish(owner.cookie, wsA, notesId, { published: false })).status,
    ).toBe(200);
    expect(
      (await publicGet(`/${wsA.slug}/articles/internal-notes`)).status,
    ).toBe(404);

    // B's published article is not reachable under A's address.
    expect((await publicGet(`/${wsA.slug}/articles/other-policy`)).status).toBe(
      404,
    );
    expect((await publicGet(`/${wsB.slug}/articles/other-policy`)).status).toBe(
      200,
    );
  });

  it("search (Arabic and English) returns only published items of this workspace", async () => {
    const search = async (q: string) => {
      const res = await publicGet(`/${wsA.slug}?${new URLSearchParams({ q })}`);
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain("secretinternaltoken");
      expect(raw).not.toContain("foreigntenanttoken");
      return indexSchema.parse(JSON.parse(raw)).results ?? [];
    };

    expect((await search("refunds")).map((r) => r.slug)).toEqual([
      "return-policy",
    ]);
    // Normalised Arabic: no article prefix and ه for ة still match.
    expect((await search("فاتوره")).map((r) => r.slug)).toEqual([
      "return-policy",
    ]);
    const shipping = await search("التوصيل مجاني");
    expect(shipping.map((r) => r.slug)).toEqual(["shipping-faq"]);
    expect(shipping[0]?.excerpt).toContain("هل التوصيل مجاني؟");
    expect(await search("secretinternaltoken")).toEqual([]);
    expect(await search("foreigntenanttoken")).toEqual([]);
    expect(await search("من")).toEqual([]);
  });

  it("a cited published source links to its article; others do not", async () => {
    const chunks = await db
      .select({ id: documentChunk.id, sourceId: documentChunk.sourceId })
      .from(documentChunk)
      .where(
        and(
          eq(documentChunk.workspaceId, wsA.orgId),
          inArray(documentChunk.sourceId, [articleId, notesId]),
        ),
      )
      .orderBy(asc(documentChunk.chunkIndex));
    const articleChunk = chunks.find((c) => c.sourceId === articleId);
    const notesChunk = chunks.find((c) => c.sourceId === notesId);
    if (!articleChunk || !notesChunk) throw new Error("chunks missing");

    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: wsA.orgId,
        agentId: wsA.agentId,
        visitorId: `vis_help${RUN_ID}`,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    const [reply] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "agent",
        content: "Refunds take 14 days.",
      })
      .returning({ id: message.id });
    if (!reply) throw new Error("message insert failed");
    await db.insert(messageSource).values([
      {
        messageId: reply.id,
        chunkId: articleChunk.id,
        quotedContent: "Refunds are accepted within 14 days",
        similarityScore: 0.9,
        citationIndex: 1,
      },
      {
        messageId: reply.id,
        chunkId: notesChunk.id,
        quotedContent: "Refund exceptions",
        similarityScore: 0.8,
        citationIndex: 2,
      },
    ]);

    const [enriched] = await getEnrichedConversationMessages({
      conversationId: conv.id,
      workspaceId: wsA.orgId,
    });
    if (!enriched) throw new Error("message missing");
    const sources = serializePublicMessage(enriched).sources;
    expect(sources.map((s) => s.articlePath)).toEqual([
      `/help/${wsA.slug}/return-policy`,
      null,
    ]);
  });

  it("purging a published item takes it off the help center and drops its text", async () => {
    const purgedArticleId = await addInline(owner.cookie, wsA, {
      name: "Warranty terms",
      type: "text",
      content: "Warranty covers purgedarticletoken defects for one year.",
    });
    const purgedFaqId = await addInline(owner.cookie, wsA, {
      name: "Warranty FAQ",
      type: "qa",
      content: JSON.stringify([
        { question: "Is purgedfaqtoken covered?", answer: "Yes, one year" },
      ]),
    });
    for (const outcome of await drainIngestionJobs(wsA.orgId)) {
      expect(outcome.status).toBe("ready");
    }
    for (const [id, slug] of [
      [purgedArticleId, "warranty-terms"],
      [purgedFaqId, "warranty-faq"],
    ] as const) {
      expect(
        (await publish(owner.cookie, wsA, id, { published: true, slug }))
          .status,
      ).toBe(200);
      expect((await publicGet(`/${wsA.slug}/articles/${slug}`)).status).toBe(
        200,
      );
    }

    for (const id of [purgedArticleId, purgedFaqId]) {
      const purged = await call(
        owner.cookie,
        `/${wsA.orgId}/agents/${wsA.agentId}/sources/${id}/resync`,
        { body: { purged: true } },
      );
      expect(purged.status).toBe(200);
    }

    // Neither page, the index nor search serves the purged content.
    for (const slug of ["warranty-terms", "warranty-faq"]) {
      expect((await publicGet(`/${wsA.slug}/articles/${slug}`)).status).toBe(
        404,
      );
    }
    const index = await publicGet(`/${wsA.slug}`);
    expect(index.status).toBe(200);
    const listed = indexSchema.parse(await index.json()).articles;
    expect(listed.map((a) => a.slug)).not.toContain("warranty-terms");
    expect(listed.map((a) => a.slug)).not.toContain("warranty-faq");
    for (const q of ["purgedarticletoken", "purgedfaqtoken"]) {
      const res = await publicGet(`/${wsA.slug}?${new URLSearchParams({ q })}`);
      expect(indexSchema.parse(await res.json()).results).toEqual([]);
    }

    // The kept text is gone; the address stays reserved but hidden.
    const rows = await db
      .select({
        id: dataSource.id,
        articleBody: dataSource.articleBody,
        publishedAt: dataSource.publishedAt,
        publicSlug: dataSource.publicSlug,
      })
      .from(dataSource)
      .where(inArray(dataSource.id, [purgedArticleId, purgedFaqId]))
      .orderBy(asc(dataSource.name));
    expect(rows).toEqual([
      {
        id: purgedFaqId,
        articleBody: null,
        publishedAt: null,
        publicSlug: "warranty-faq",
      },
      {
        id: purgedArticleId,
        articleBody: null,
        publishedAt: null,
        publicSlug: "warranty-terms",
      },
    ]);

    // An emptied item cannot be published again until it has content.
    for (const id of [purgedArticleId, purgedFaqId]) {
      expect(
        (await publish(owner.cookie, wsA, id, { published: true })).status,
      ).toBe(409);
    }
  }, 60_000);
});
