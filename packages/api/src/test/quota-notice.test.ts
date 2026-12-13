/**
 * Issue #414: owners/admins get one email at 80% and one at 100% of the
 * monthly AI quota, at most once per threshold per UTC month (even when
 * turns race), and the claims reset in the next UTC month.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq, inArray } from "@workspace/db";
import { member, organization, quotaNotice, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  notifyQuotaThresholds,
  quotaPeriod,
  reachedThreshold,
} from "../modules/billing/quota-notice";

import type { QuotaNoticeDependencies } from "../modules/billing/quota-notice";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `quota-org-${RUN_ID}`;
const SLUG = `quota-notice-${RUN_ID}`;
const users = {
  owner: `quota-owner-${RUN_ID}`,
  admin: `quota-admin-${RUN_ID}`,
  member: `quota-member-${RUN_ID}`,
};
const emailOf = (id: string) => `${id}@example.com`;
const DEC = new Date("2026-12-10T12:00:00Z");
const JAN = new Date("2027-01-01T00:00:00Z");

interface Sent {
  to: string;
  threshold: number;
  variables: { url: string; used: string; limit: string };
}

const capture = () => {
  const sent: Sent[] = [];
  const deps: QuotaNoticeDependencies = {
    isConfigured: () => true,
    send: (email) => {
      sent.push(email);
      return Promise.resolve();
    },
  };
  return { sent, deps };
};

const notify = (used: number, now: Date, deps: QuotaNoticeDependencies) =>
  notifyQuotaThresholds({ workspaceId: ORG_ID, used, limit: 1000, now }, deps);

beforeAll(async () => {
  process.env.URL ??= "http://localhost:3000";
  await db.insert(user).values(
    Object.values(users).map((id) => ({
      id,
      name: id,
      email: emailOf(id),
    })),
  );
  await db.insert(organization).values({
    id: ORG_ID,
    name: "Quota",
    slug: SLUG,
    createdAt: new Date(),
  });
  await db.insert(member).values(
    Object.entries(users).map(([role, userId]) => ({
      id: `${userId}-m`,
      organizationId: ORG_ID,
      userId,
      role,
      createdAt: new Date(),
    })),
  );
});

afterAll(async () => {
  await db.delete(quotaNotice).where(eq(quotaNotice.workspaceId, ORG_ID));
  await db.delete(organization).where(eq(organization.id, ORG_ID));
  await db.delete(user).where(inArray(user.id, Object.values(users)));
});

describe("reachedThreshold", () => {
  it("returns the highest threshold reached", () => {
    expect(reachedThreshold(799, 1000)).toBeNull();
    expect(reachedThreshold(800, 1000)).toBe(80);
    expect(reachedThreshold(999, 1000)).toBe(80);
    expect(reachedThreshold(1000, 1000)).toBe(100);
    expect(reachedThreshold(1200, 1000)).toBe(100);
    expect(reachedThreshold(5, 0)).toBeNull();
  });

  it("keys the period by UTC month", () => {
    expect(quotaPeriod(DEC)).toBe("2026-12");
    expect(quotaPeriod(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(quotaPeriod(JAN)).toBe("2027-01");
  });
});

describe("notifyQuotaThresholds", () => {
  it("sends nothing below 80%", async () => {
    const { sent, deps } = capture();
    expect(await notify(799, DEC, deps)).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("emails owners and admins once at 80%, even when turns race", async () => {
    const { sent, deps } = capture();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => notify(800, DEC, deps)),
    );
    expect(results.filter((r) => r === 80)).toHaveLength(1);
    expect(sent.map((s) => s.to).sort()).toEqual(
      [emailOf(users.admin), emailOf(users.owner)].sort(),
    );
    expect(sent.every((s) => s.threshold === 80)).toBe(true);
    expect(sent[0]!.variables).toEqual({
      url: new URL(
        `/dashboard/${SLUG}/settings/billing`,
        process.env.URL,
      ).toString(),
      used: "800",
      limit: "1,000",
    });

    expect(await notify(900, DEC, deps)).toBeNull();
    expect(sent).toHaveLength(2);
  });

  it("sends one more email at 100%, once", async () => {
    const { sent, deps } = capture();
    const results = await Promise.all([
      notify(1000, DEC, deps),
      notify(1001, DEC, deps),
    ]);
    expect(results.filter((r) => r === 100)).toHaveLength(1);
    expect(sent).toHaveLength(2);
    expect(sent.every((s) => s.threshold === 100)).toBe(true);
    expect(await notify(1500, DEC, deps)).toBeNull();
    expect(sent).toHaveLength(2);
  });

  it("resets next UTC month", async () => {
    const { sent, deps } = capture();
    expect(await notify(800, JAN, deps)).toBe(80);
    expect(await notify(1000, JAN, deps)).toBe(100);
    expect(sent.map((s) => s.threshold)).toEqual([80, 80, 100, 100]);
  });

  it("crossing both at once sends only the 100% email", async () => {
    const { sent, deps } = capture();
    const FEB = new Date("2027-02-03T00:00:00Z");
    expect(await notify(1000, FEB, deps)).toBe(100);
    expect(await notify(1000, FEB, deps)).toBeNull();
    expect(sent.map((s) => s.threshold)).toEqual([100, 100]);
  });

  it("claims nothing when email is not configured", async () => {
    const { sent } = capture();
    const MAR = new Date("2027-03-03T00:00:00Z");
    expect(
      await notify(800, MAR, {
        isConfigured: () => false,
        send: () => Promise.resolve(),
      }),
    ).toBeNull();
    const { deps } = capture();
    expect(await notify(800, MAR, deps)).toBe(80);
    expect(sent).toHaveLength(0);
  });

  it("releases the claim when every send fails, so a later turn retries", async () => {
    const APR = new Date("2027-04-03T00:00:00Z");
    const failing: QuotaNoticeDependencies = {
      isConfigured: () => true,
      send: () => Promise.reject(new Error("smtp down")),
    };
    await expect(notify(1000, APR, failing)).rejects.toThrow(/claim released/);

    const { sent, deps } = capture();
    expect(await notify(1000, APR, deps)).toBe(100);
    expect(sent).toHaveLength(2);
    expect(await notify(1000, APR, deps)).toBeNull();
  });

  it("still emails the other recipients when one send fails", async () => {
    const MAY = new Date("2027-05-03T00:00:00Z");
    const { sent, deps } = capture();
    const partial: QuotaNoticeDependencies = {
      ...deps,
      send: (email) =>
        email.to === emailOf(users.owner)
          ? Promise.reject(new Error("bad address"))
          : deps.send!(email),
    };
    expect(await notify(800, MAY, partial)).toBe(80);
    expect(sent.map((s) => s.to)).toEqual([emailOf(users.admin)]);
    expect(await notify(800, MAY, deps)).toBeNull();
  });
});
