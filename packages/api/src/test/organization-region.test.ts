import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import { organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** Issue #659: the data region is chosen at signup and fixed afterwards. */

const RUN_ID = crypto.randomUUID().slice(0, 8);
const USER_ID = `region-user-${RUN_ID}`;
const createdOrgIds: string[] = [];

const createOrganization = (slug: string, region?: string) => {
  const body = {
    name: `Region ${slug}`,
    slug: `${slug}-${RUN_ID}`,
    userId: USER_ID,
    ...(region === undefined ? {} : { region }),
  };
  return auth.api.createOrganization({ body });
};

const statusOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && "status" in error) return error.status;
    throw error;
  }
  return "OK";
};

beforeAll(async () => {
  await db.insert(user).values({
    id: USER_ID,
    name: "Region test",
    email: `${USER_ID}@example.com`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});

afterAll(async () => {
  if (createdOrgIds.length > 0) {
    await db
      .delete(organization)
      .where(inArray(organization.id, createdOrgIds));
  }
  await db.delete(user).where(eq(user.id, USER_ID));
});

const regionOf = async (id: string) => {
  const [row] = await db
    .select({ region: organization.region })
    .from(organization)
    .where(eq(organization.id, id));
  return row?.region;
};

describe("organization region at signup", () => {
  it("defaults to ksa", async () => {
    const org = await createOrganization("default");
    createdOrgIds.push(org.id);
    expect(await regionOf(org.id)).toBe("ksa");
  });

  it("accepts an explicit ksa", async () => {
    const org = await createOrganization("explicit", "ksa");
    createdOrgIds.push(org.id);
    expect(await regionOf(org.id)).toBe("ksa");
  });

  it("rejects a value outside the region schema", async () => {
    expect(await statusOf(createOrganization("unknown", "uk"))).toBe(
      "BAD_REQUEST",
    );
  });

  it("rejects a region that is not configured yet", async () => {
    expect(await statusOf(createOrganization("eu", "eu"))).toBe("BAD_REQUEST");
  });
});
