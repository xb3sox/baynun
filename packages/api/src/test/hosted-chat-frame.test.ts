import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { inArray } from "@workspace/db";
import { agent, allowedDomain, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { createAdmission, getHostedChatFrame } from "../lib/hosted-chat-frame";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgA = { id: generateId(), slug: `frame-a-${RUN_ID}` };
const orgB = { id: generateId(), slug: `frame-b-${RUN_ID}` };
const shared = `frame-shared-${RUN_ID}`;
const unique = `frame-unique-${RUN_ID}`;
const draft = `frame-draft-${RUN_ID}`;
const agents = {
  aShared: generateId(),
  bShared: generateId(),
  aUnique: generateId(),
  aDraft: generateId(),
};
const NONE = { agentId: null, domains: [] };

describe("getHostedChatFrame", () => {
  beforeAll(async () => {
    await db.insert(organization).values(
      [orgA, orgB].map((org) => ({
        ...org,
        name: org.slug,
        createdAt: new Date(),
      })),
    );
    await db.insert(agent).values([
      {
        id: agents.aShared,
        workspaceId: orgA.id,
        slug: shared,
        status: "active",
        name: "A",
      },
      {
        id: agents.bShared,
        workspaceId: orgB.id,
        slug: shared,
        status: "active",
        name: "B",
      },
      {
        id: agents.aUnique,
        workspaceId: orgA.id,
        slug: unique,
        status: "active",
        name: "U",
      },
      {
        id: agents.aDraft,
        workspaceId: orgA.id,
        slug: draft,
        status: "draft",
        name: "D",
      },
    ]);
    await db.insert(allowedDomain).values([
      { agentId: agents.aShared, domain: "a.example.com" },
      { agentId: agents.bShared, domain: "b.example.com" },
      { agentId: agents.aUnique, domain: "*.unique.example.com" },
      { agentId: agents.aDraft, domain: "draft.example.com" },
    ]);
  });

  afterAll(async () => {
    // Agents and their domains cascade with the workspace.
    await db
      .delete(organization)
      .where(inArray(organization.id, [orgA.id, orgB.id]));
  });

  it("returns only the addressed workspace agent and its domains", async () => {
    expect(
      await getHostedChatFrame({ agentSlug: shared, workspaceSlug: orgA.slug }),
    ).toEqual({ agentId: agents.aShared, domains: ["a.example.com"] });
    expect(
      await getHostedChatFrame({ agentSlug: shared, workspaceSlug: orgB.slug }),
    ).toEqual({ agentId: agents.bShared, domains: ["b.example.com"] });
  });

  it("never resolves a bare slug, even when only one agent has it", async () => {
    // Slugs are unique per workspace only; hosted links carry the workspace.
    expect(await getHostedChatFrame({ agentSlug: unique })).toEqual(NONE);
    expect(await getHostedChatFrame({ agentSlug: shared })).toEqual(NONE);
  });

  it("ignores inactive, unknown and mismatched agents", async () => {
    expect(await getHostedChatFrame({ agentSlug: draft })).toEqual(NONE);
    expect(
      await getHostedChatFrame({ agentSlug: `missing-${RUN_ID}` }),
    ).toEqual(NONE);
    expect(
      await getHostedChatFrame({ agentSlug: unique, workspaceSlug: orgB.slug }),
    ).toEqual(NONE);
  });

  it("resolves the same in a timed transaction behind a transaction pooler (#1045)", async () => {
    const server = await vi.importActual<typeof import("@workspace/db/server")>(
      "@workspace/db/server",
    );
    const timed = vi.fn<typeof server.withStatementTimeouts>(
      server.withStatementTimeouts,
    );
    vi.resetModules();
    vi.doMock("@workspace/db/server", () => ({
      ...server,
      IS_TRANSACTION_POOLED: true,
      withStatementTimeouts: timed,
    }));
    try {
      const pooled = await import("../lib/hosted-chat-frame");
      expect(
        await pooled.getHostedChatFrame({
          agentSlug: shared,
          workspaceSlug: orgA.slug,
        }),
      ).toEqual({ agentId: agents.aShared, domains: ["a.example.com"] });
      expect(timed).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock("@workspace/db/server");
      vi.resetModules();
    }
  });
});

describe("createAdmission", () => {
  it("refuses work beyond the limit until earlier work settles", async () => {
    const admit = createAdmission(2);
    const gates: (() => void)[] = [];
    const slow = () =>
      new Promise<string>((resolve) => gates.push(() => resolve("ran")));

    const first = admit(slow, "refused");
    const second = admit(slow, "refused");
    expect(await admit(slow, "refused")).toBe("refused");

    gates.shift()?.();
    expect(await first).toBe("ran");
    const third = admit(slow, "refused");
    gates.forEach((open) => open());
    expect(await Promise.all([second, third])).toEqual(["ran", "ran"]);
  });

  it("frees the slot when the task fails", async () => {
    const admit = createAdmission(1);
    await expect(
      admit(() => Promise.reject(new Error("db down")), "refused"),
    ).rejects.toThrow("db down");
    expect(await admit(async () => "ran", "refused")).toBe("ran");
  });
});
