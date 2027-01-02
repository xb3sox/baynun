import { and, desc, eq, gt } from "@workspace/db";
import { session } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** The person's open sessions, the most recently used first. */
export const getSessions = (userId: string) =>
  db
    .select({
      id: session.id,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())))
    .orderBy(desc(session.updatedAt), desc(session.id));

export const getSession = ({ id, userId }: { id: string; userId: string }) =>
  db
    .select({ token: session.token })
    .from(session)
    .where(
      and(
        eq(session.id, id),
        eq(session.userId, userId),
        gt(session.expiresAt, new Date()),
      ),
    )
    .limit(1);
