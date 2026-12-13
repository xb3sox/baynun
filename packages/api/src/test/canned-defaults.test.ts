/**
 * Issue #64: Arabic default canned responses for a new workspace. Runs
 * against the real database so the per-workspace unique title index decides
 * what an existing workspace keeps.
 */
import { afterAll, describe, expect, it } from "vitest";

import {
  auth,
  getDefaultCannedResponses,
  seedDefaultCannedResponses,
} from "@workspace/auth/server";
import { eq } from "@workspace/db";
import { cannedResponse, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

async function createWorkspace(label: string): Promise<string> {
  const id = `canned_defaults_${label}_${RUN_ID}`;
  orgIds.push(id);
  await db.insert(organization).values({
    id,
    name: `Canned defaults ${label} ${RUN_ID}`,
    slug: id.replaceAll("_", "-"),
    createdAt: new Date(),
  });
  return id;
}

const listFor = (workspaceId: string) =>
  db
    .select({ title: cannedResponse.title, body: cannedResponse.body })
    .from(cannedResponse)
    .where(eq(cannedResponse.workspaceId, workspaceId));

describe("Issue #64: default canned responses", () => {
  afterAll(async () => {
    for (const id of orgIds) {
      await db.delete(organization).where(eq(organization.id, id));
    }
    for (const id of userIds) {
      await db.delete(user).where(eq(user.id, id));
    }
  });

  it("seeds Arabic replies when Better Auth creates a workspace", async () => {
    const signUp = await auth.api.signUpEmail({
      body: {
        email: `canned-defaults-${RUN_ID}@example.com`,
        password: "TestPassword123!",
        name: `Canned defaults ${RUN_ID}`,
      },
    });
    userIds.push(signUp.user.id);

    const created = await auth.api.createOrganization({
      body: {
        name: `Canned defaults hook ${RUN_ID}`,
        slug: `canned-defaults-hook-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!created) throw new Error("expected a workspace");
    orgIds.push(created.id);

    const expected = await getDefaultCannedResponses("ar");
    expect(await listFor(created.id)).toEqual(expect.arrayContaining(expected));
    expect(await listFor(created.id)).toHaveLength(expected.length);
  });

  it("seeds Arabic replies once per workspace", async () => {
    const workspaceId = await createWorkspace("fresh");

    const created = await seedDefaultCannedResponses(workspaceId);
    expect(created.length).toBeGreaterThanOrEqual(3);
    for (const row of created) {
      expect(row.title).toMatch(/[؀-ۿ]/);
      expect(row.body).toMatch(/[؀-ۿ]/);
    }

    // Idempotent: a second run adds nothing.
    expect(await seedDefaultCannedResponses(workspaceId)).toEqual([]);
    expect(await listFor(workspaceId)).toHaveLength(created.length);
  });

  it("keeps a reply the workspace already has under the same title", async () => {
    const workspaceId = await createWorkspace("existing");
    const [first] = await seedDefaultCannedResponses(workspaceId);
    if (!first) throw new Error("expected a default reply");
    await db
      .update(cannedResponse)
      .set({ body: "نص مخصص" })
      .where(eq(cannedResponse.workspaceId, workspaceId));

    expect(await seedDefaultCannedResponses(workspaceId)).toEqual([]);
    const rows = await listFor(workspaceId);
    expect(rows.every((row) => row.body === "نص مخصص")).toBe(true);
  });

  it("does not touch other workspaces", async () => {
    const a = await createWorkspace("a");
    const b = await createWorkspace("b");
    await seedDefaultCannedResponses(a);
    expect(await listFor(b)).toEqual([]);
  });
});
