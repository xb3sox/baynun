import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent as agentTable,
  customer,
  dataSource,
  documentChunk,
  ingestionJob,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_UPLOAD_TYPES,
} from "@workspace/shared/constants";

import { appRouter } from "../index";
import { calculateEmbeddingCostUsd } from "../modules/chat/model-gateway";
import {
  GENERIC_FAILURE_REASON,
  publicFailureReason,
  withPublicReason,
} from "../modules/knowledge/failure-reason";
import {
  CRAWL_FAILURE,
  createEmbeddingMeter,
  INGEST_REFUSED,
} from "../modules/knowledge/indexer";
import { drainIngestionJobs } from "./knowledge-worker";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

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

const listSchema = z.object({
  sources: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.string(),
      lastError: z.string().nullable(),
    }),
  ),
});

describe("knowledge sources API used by the Add sources sheet", () => {
  let cookie = "";
  let orgId = "";
  let agentId = "";

  beforeAll(async () => {
    const email = `knowledge-sources-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Sources" },
    });
    createdUserIds.push(signUp.user.id);
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, signUp.user.id));
    const signIn = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    cookie = signIn.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .filter((entry) => !entry?.includes("session_data"))
      .join("; ");

    const org = await auth.api.createOrganization({
      body: {
        name: `Sources ${RUN_ID}`,
        slug: `sources-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create organization");
    orgId = org.id;
    createdOrgIds.push(org.id);

    const created = await call(cookie, `/${orgId}/agents`, {
      body: { name: "Sources agent", language: "en" },
    });
    if (created.status !== 201) throw new Error("Failed to create agent");
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await created.json()).agent.id;
  }, 30_000);

  afterAll(async () => {
    await db.delete(agentTable).where(eq(agentTable.workspaceId, orgId));
    if (createdOrgIds.length > 0) {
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

  const sourcesUrl = () => `/${orgId}/agents/${agentId}/sources`;

  it("indexes pasted text and a Q&A set without S3 or the network", async () => {
    const text = await call(cookie, `${sourcesUrl()}/inline`, {
      body: {
        name: "Return policy",
        type: "text",
        contentType: "text/plain",
        content: "Returns are accepted within 14 days with the receipt.",
      },
    });
    expect(text.status).toBe(202);

    const qa = await call(cookie, `${sourcesUrl()}/inline`, {
      body: {
        name: "Opening hours",
        type: "qa",
        contentType: "application/x-qa+json",
        content: JSON.stringify([
          { question: "متى تفتحون؟", answer: "من الأحد إلى الخميس" },
        ]),
      },
    });
    expect(qa.status).toBe(202);

    // The worker indexes both.
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { status: "ready" },
      { status: "ready" },
    ]);
  });

  it("flags unreadable and conflicting sources on the health endpoint (#623)", async () => {
    const add = async (name: string, content: string) => {
      const res = await call(cookie, `${sourcesUrl()}/inline`, {
        body: { name, type: "text", contentType: "text/plain", content },
      });
      expect(res.status).toBe(202);
      return z.object({ sourceId: z.string() }).parse(await res.json())
        .sourceId;
    };
    const intro =
      "Our stores sell home appliances and electronics across the kingdom.";
    const oldFees = await add(
      "Old fees",
      `Delivery charge: 25 SAR\n${intro} Couriers call before they arrive.`,
    );
    const newFees = await add(
      "New fees",
      `Delivery charge: 35 SAR\n${intro} Card payment works at the door.`,
    );
    const blank = await add("Cover page", "Price list 2026");
    await drainIngestionJobs(orgId);

    const res = await call(cookie, `${sourcesUrl()}/health`, {
      method: "GET",
    });
    expect(res.status).toBe(200);
    const { sources } = z
      .object({
        sources: z.array(
          z.object({
            sourceId: z.string(),
            status: z.string(),
            flags: z.array(
              z.object({
                kind: z.string(),
                reason: z.string(),
                fix: z.string(),
                relatedSource: z
                  .object({ id: z.string(), name: z.string() })
                  .optional(),
              }),
            ),
          }),
        ),
      })
      .parse(await res.json());
    const byId = new Map(sources.map((s) => [s.sourceId, s]));

    expect(byId.get(blank)?.status).toBe("unreadable");
    expect(byId.get(oldFees)?.flags).toContainEqual(
      expect.objectContaining({
        kind: "conflicting",
        relatedSource: { id: newFees, name: "New fees" },
      }),
    );
    expect(byId.get(newFees)?.status).toBe("conflicting");

    // A signed-out caller cannot read it.
    const other = await call("", `/${orgId}/agents/${agentId}/sources/health`, {
      method: "GET",
    });
    expect(other.status).toBe(401);
  });

  it("returns a Q&A set's pairs for editing, saves the edit, and deletes its chunks with it", async () => {
    const created = await call(cookie, `${sourcesUrl()}/inline`, {
      body: {
        name: "Prices FAQ",
        type: "qa",
        contentType: "application/x-qa+json",
        content: JSON.stringify([
          { question: "How much is a latte?", answer: "18 SAR" },
          { question: "Do you deliver?", answer: "Yes, in Riyadh" },
        ]),
      },
    });
    expect(created.status).toBe(202);
    const { sourceId } = z
      .object({ sourceId: z.string() })
      .parse(await created.json());
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { status: "ready" },
    ]);
    const pairsSchema = z.object({
      pairs: z.array(z.object({ question: z.string(), answer: z.string() })),
    });

    const read = await call(cookie, `${sourcesUrl()}/${sourceId}/qa`, {
      method: "GET",
    });
    expect(read.status).toBe(200);
    expect(pairsSchema.parse(await read.json()).pairs).toEqual([
      { question: "How much is a latte?", answer: "18 SAR" },
      { question: "Do you deliver?", answer: "Yes, in Riyadh" },
    ]);

    const edited = await call(cookie, `${sourcesUrl()}/${sourceId}/resync`, {
      body: {
        content: JSON.stringify([
          { question: "How much is a latte?", answer: "19 SAR" },
        ]),
      },
    });
    expect(edited.status).toBe(202);
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { status: "ready" },
    ]);
    const reread = await call(cookie, `${sourcesUrl()}/${sourceId}/qa`, {
      method: "GET",
    });
    expect(pairsSchema.parse(await reread.json()).pairs).toEqual([
      { question: "How much is a latte?", answer: "19 SAR" },
    ]);

    const removed = await call(cookie, `${sourcesUrl()}/${sourceId}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    const left = await db
      .select({ id: documentChunk.id })
      .from(documentChunk)
      .where(eq(documentChunk.sourceId, sourceId));
    expect(left).toEqual([]);
    const gone = await call(cookie, `${sourcesUrl()}/${sourceId}/qa`, {
      method: "GET",
    });
    expect(gone.status).toBe(404);
  });

  it("fails a malformed Q&A set once (no retry), and reports the reason on the job and the list", async () => {
    const res = await call(cookie, `${sourcesUrl()}/inline`, {
      body: {
        name: "Broken Q&A",
        type: "qa",
        contentType: "application/x-qa+json",
        content: JSON.stringify([{ question: "Only a question" }]),
      },
    });
    expect(res.status).toBe(202);
    const queued = z
      .object({ sourceId: z.string(), jobId: z.string() })
      .parse(await res.json());
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { status: "failed" },
    ]);

    // What the sheet polls: the job it queued, with the reason.
    const polled = z
      .object({
        job: z.object({ status: z.string(), error: z.string().nullable() }),
      })
      .parse(
        await (
          await call(
            cookie,
            `${sourcesUrl()}/${queued.sourceId}?jobId=${queued.jobId}`,
            { method: "GET" },
          )
        ).json(),
      );
    expect(polled.job.status).toBe("failed");
    const failure = {
      sourceId: queued.sourceId,
      errorMessage: polled.job.error ?? "",
    };
    expect(failure.errorMessage).toMatch(/question and answer/i);

    const listed = listSchema.parse(
      await (await call(cookie, sourcesUrl(), { method: "GET" })).json(),
    );
    const failed = listed.sources.find(
      (source) => source.id === failure.sourceId,
    );
    expect(failed).toMatchObject({
      status: "failed",
      lastError: failure.errorMessage,
    });
    const ready = listed.sources.filter((source) => source.status === "ready");
    expect(ready.length).toBeGreaterThanOrEqual(2);
    for (const source of ready) expect(source.lastError).toBeNull();

    // The sheet removes the failed copy after showing the reason.
    const removed = await call(cookie, `${sourcesUrl()}/${failure.sourceId}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
  });

  it("reports the latest failed job as the reason", async () => {
    const [source] = await db
      .insert(dataSource)
      .values({
        workspaceId: orgId,
        agentId,
        type: "file",
        name: "scan.pdf",
        status: "failed",
        contentHash: `test-${RUN_ID}`,
      })
      .returning();
    if (!source) throw new Error("Failed to insert source");
    await db.insert(ingestionJob).values([
      {
        workspaceId: orgId,
        sourceId: source.id,
        idempotencyKey: `${source.id}:old`,
        status: "failed",
        errorMessage: "No extractable text found in document",
        createdAt: new Date(Date.now() - 60_000),
      },
      {
        workspaceId: orgId,
        sourceId: source.id,
        idempotencyKey: `${source.id}:new`,
        status: "failed",
        errorMessage: "Document parsing timed out",
      },
    ]);

    const listed = listSchema.parse(
      await (await call(cookie, sourcesUrl(), { method: "GET" })).json(),
    );
    expect(
      listed.sources.find((item) => item.id === source.id)?.lastError,
    ).toBe("Document parsing timed out");
  });

  it("meters embedding batches so their sum is the price of the combined usage", () => {
    const model = "text-embedding-3-small";
    const meter = createEmbeddingMeter();
    const batches = [meter(model, 10_020), meter(model, 20)];
    const combined = calculateEmbeddingCostUsd(model, 10_040);
    expect(combined).toBe(0.000201);
    // Pricing each batch alone would record 0.000200 in total.
    expect(Number(batches.reduce((sum, usd) => sum + usd, 0).toFixed(6))).toBe(
      combined,
    );
  });

  it("only passes on failure reasons a person can act on", () => {
    expect(publicFailureReason(null)).toBeNull();
    expect(publicFailureReason("  ")).toBeNull();
    for (const safe of [
      "Unsupported content type: Invalid PDF signature",
      "Unsupported content type: Invalid JSON document",
      "Unsupported content type: Invalid Q&A JSON format; each item must include question and answer",
      "Unsupported content type: application/zip",
      "No extractable text found in document",
      "File exceeds 25MB limit",
      "Document parsing timed out",
      ...Object.values(CRAWL_FAILURE),
      ...Object.values(INGEST_REFUSED),
    ]) {
      expect(publicFailureReason(safe)).toBe(safe);
    }
    // Anything else, known infrastructure error or not, is replaced.
    for (const internal of [
      "Failed query: insert into data_source (id) values ($1) params: abc",
      "fetch failed",
      "Incorrect API key provided: <your-op*********key>.",
      "connect ECONNREFUSED 127.0.0.1:5432",
      "ENOENT: no such file or directory, open '/srv/app/uploads/x.pdf'",
      "Blocked private storageUrl hostname",
      "Something nobody has thought of yet",
    ]) {
      expect(publicFailureReason(internal)).toBe(GENERIC_FAILURE_REASON);
    }
    const ready: { status: string; errorMessage?: string } = {
      status: "ready",
    };
    const failed: { status: string; errorMessage?: string } = {
      status: "failed",
      errorMessage: "fetch failed",
    };
    expect(withPublicReason(ready)).toEqual({ status: "ready" });
    expect(withPublicReason(failed)).toEqual({
      status: "failed",
      errorMessage: GENERIC_FAILURE_REASON,
    });
  });

  it("validates upload requests against the shared types and size limit", async () => {
    const upload = (body: Record<string, unknown>) =>
      call(cookie, `${sourcesUrl()}/upload-url`, { body });

    const wrongType = await upload({
      filename: "slides.pptx",
      contentType:
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      sizeBytes: 100,
    });
    expect(wrongType.status).toBe(422);

    const tooBig = await upload({
      filename: "big.pdf",
      contentType: "application/pdf",
      sizeBytes: KNOWLEDGE_MAX_FILE_BYTES + 1,
    });
    expect(tooBig.status).toBe(422);

    // Every shared type passes validation (the response may still fail later
    // on storage, but never on the schema).
    for (const contentType of KNOWLEDGE_UPLOAD_TYPES) {
      const res = await upload({
        filename: "file.bin",
        contentType,
        sizeBytes: 1_000,
      });
      expect(res.status).not.toBe(422);
    }
  });
});
