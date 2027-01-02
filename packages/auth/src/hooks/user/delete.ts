import { canSubscriptionStillBill } from "@workspace/billing";
import { getCustomersWithPurchasesByReferenceId } from "@workspace/billing/server";
import { eq } from "@workspace/db";
import { member } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  getOrganizationsBlockingAccountDeletion,
  syncSubscriptionSeats,
} from "../../lib/server";
import {
  eraseUserSignupAttribution,
  eraseUserWaitlistEntry,
} from "../../lib/signup-attribution";
import { actorOfSession, recordTeamChange } from "../organization/audit";
import { findOpenChats, releaseChats } from "../organization/release";
import { DatabaseHooks } from "../types";

interface Left {
  organizationIds: string[];
  /** The delete empties their assignee, so they are read before it. */
  openChats: Awaited<ReturnType<typeof findOpenChats>>;
}

const leftByDeletedUser = new WeakMap<object, Left>();

export const deleteUser = {
  before: async (user) => {
    const blockingOrganizations = await getOrganizationsBlockingAccountDeletion(
      { userId: user.id },
    );

    if (blockingOrganizations.length > 0) {
      throw new Error(
        "You cannot delete your account because you are the sole owner of one or more organizations.",
      );
    }

    const customers = await getCustomersWithPurchasesByReferenceId(user.id);
    const activeSubscriptions = customers.flatMap((customer) =>
      customer.subscriptions.filter(canSubscriptionStillBill),
    );

    if (activeSubscriptions.length > 0) {
      throw new Error(
        "You cannot delete your account because you have active subscriptions.",
      );
    }

    // Before the delete: it sets the row's user to null (issue #564).
    await eraseUserSignupAttribution(user.id);
    await eraseUserWaitlistEntry(user.email);

    const memberships = await db
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, user.id));

    leftByDeletedUser.set(user, {
      organizationIds: [
        ...new Set(memberships.map((membership) => membership.organizationId)),
      ],
      openChats: await findOpenChats(user.id),
    });
  },
  after: async (user, ctx) => {
    const { organizationIds = [], openChats } =
      leftByDeletedUser.get(user) ?? {};
    leftByDeletedUser.delete(user);

    for (const workspaceId of organizationIds) {
      await releaseChats({ workspaceId, userId: user.id }, openChats);
    }
    await Promise.all(
      organizationIds.map((organizationId) =>
        syncSubscriptionSeats(organizationId),
      ),
    );
    // The memberships went with the account: a leave, or a removal by
    // Baynun's staff, the only others who can delete an account.
    const session = ctx?.context.session;
    const isOwn = !session || session.user.id === user.id;
    const actor = session
      ? { isSupport: !isOwn, ...actorOfSession(session) }
      : { actorUserId: user.id };
    for (const workspaceId of organizationIds) {
      await recordTeamChange({
        workspaceId,
        action: isOwn ? "team.leave" : "team.remove",
        ...actor,
        target: { type: "member", id: user.id },
        headers: ctx?.headers,
      });
    }
  },
} satisfies NonNullable<DatabaseHooks["user"]>["delete"];
