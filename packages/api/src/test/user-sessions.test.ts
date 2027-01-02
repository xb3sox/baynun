import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { inArray } from "@workspace/db";
import { session, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { getSessions } from "../modules/user/queries";

const HOUR = 60 * 60 * 1000;
const now = Date.now();
const at = (hours: number) => new Date(now + hours * HOUR);

const RUN_ID = crypto.randomUUID().slice(0, 8);
const me = generateId();
const other = generateId();
const ids = {
  old: `old-${RUN_ID}`,
  recent: `recent-${RUN_ID}`,
  expired: `expired-${RUN_ID}`,
  other: `other-${RUN_ID}`,
};

describe("getSessions", () => {
  beforeAll(async () => {
    await db.insert(user).values(
      [me, other].map((id) => ({
        id,
        name: "Sessions",
        email: `sessions-${id}@example.test`,
      })),
    );
    await db.insert(session).values(
      [
        // Signed in long ago and used an hour ago: newer than one opened since.
        { id: ids.recent, userId: me, createdAt: at(-90), updatedAt: at(-1) },
        { id: ids.old, userId: me, createdAt: at(-50), updatedAt: at(-48) },
        { id: ids.expired, userId: me, createdAt: at(-9), updatedAt: at(0) },
        { id: ids.other, userId: other, createdAt: at(-1), updatedAt: at(0) },
      ].map((row) => ({
        ...row,
        token: `token-${row.id}`,
        expiresAt: at(row.id === ids.expired ? -1 : 24),
        ipAddress: "192.0.2.1",
        userAgent: "test",
      })),
    );
  });

  afterAll(async () => {
    // Sessions go with their user.
    await db.delete(user).where(inArray(user.id, [me, other]));
  });

  it("lists the person's open sessions, last used first, with both dates", async () => {
    expect(await getSessions(me)).toEqual([
      {
        id: ids.recent,
        ipAddress: "192.0.2.1",
        userAgent: "test",
        createdAt: at(-90),
        updatedAt: at(-1),
      },
      {
        id: ids.old,
        ipAddress: "192.0.2.1",
        userAgent: "test",
        createdAt: at(-50),
        updatedAt: at(-48),
      },
    ]);
  });
});
