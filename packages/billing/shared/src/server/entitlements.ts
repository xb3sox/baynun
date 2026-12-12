import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** When the workspace's free trial ends (#71); null if it never had one. */
export const getWorkspaceTrialEndsAt = async (
  workspaceId: string,
): Promise<Date | null> => {
  const [workspace] = await db
    .select({ trialEndsAt: organization.trialEndsAt })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return workspace?.trialEndsAt ?? null;
};
