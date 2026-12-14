import { afterAll, describe, expect, it } from "vitest";

import { eq, sql } from "../index";
import { getDatabaseUrl } from "../region";
import { organization } from "../schema";
import { db } from "../server";

/** Issue #659: each organisation has a fixed data region. */

const RUN_ID = crypto.randomUUID().slice(0, 8);
const createdIds: string[] = [];

const createOrganization = async (region?: "ksa" | "eu" | "us") => {
  const id = `org-region-${RUN_ID}-${createdIds.length}`;
  createdIds.push(id);
  const [row] = await db
    .insert(organization)
    .values({ id, name: id, slug: id, createdAt: new Date(), region })
    .returning();
  return row;
};

const pgErrorCode = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    if (cause && typeof cause === "object" && "code" in cause) {
      return cause.code;
    }
    throw error;
  }
  return undefined;
};

afterAll(async () => {
  for (const id of createdIds) {
    await db.delete(organization).where(eq(organization.id, id));
  }
});

describe("organization.region", () => {
  it("defaults to ksa", async () => {
    const row = await createOrganization();
    expect(row?.region).toBe("ksa");
  });

  it("stores the region chosen at creation", async () => {
    const row = await createOrganization("eu");
    expect(row?.region).toBe("eu");
  });

  it("rejects an unknown region", async () => {
    const id = `org-region-${RUN_ID}-bad`;
    createdIds.push(id);
    const code = await pgErrorCode(
      db.execute(
        sql`insert into organization (id, name, slug, created_at, region) values (${id}, ${id}, ${id}, now(), 'uk')`,
      ),
    );
    expect(code).toBe("23514");
  });

  it("cannot be changed after creation", async () => {
    const row = await createOrganization();
    const code = await pgErrorCode(
      db
        .update(organization)
        .set({ region: "us" })
        .where(eq(organization.id, row?.id ?? "")),
    );
    expect(code).toBe("23001");
    const [after] = await db
      .select({ region: organization.region })
      .from(organization)
      .where(eq(organization.id, row?.id ?? ""));
    expect(after?.region).toBe("ksa");
  });

  it("still allows other columns to change", async () => {
    const row = await createOrganization();
    await db
      .update(organization)
      .set({ name: `renamed-${RUN_ID}` })
      .where(eq(organization.id, row?.id ?? ""));
    const [after] = await db
      .select({ name: organization.name, region: organization.region })
      .from(organization)
      .where(eq(organization.id, row?.id ?? ""));
    expect(after).toEqual({ name: `renamed-${RUN_ID}`, region: "ksa" });
  });
});

describe("getDatabaseUrl", () => {
  it("uses DATABASE_URL for ksa", () => {
    expect(getDatabaseUrl("ksa")).toBe(process.env.DATABASE_URL);
  });

  it("fails loudly for a region with no database yet", () => {
    expect(() => getDatabaseUrl("eu")).toThrow(/eu/);
  });
});
