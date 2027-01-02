import * as z from "zod";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/server";
import { getInvitation, getSession } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { Invitation } from "~/modules/organization/invitations/invitation";
import { InvitationEmailMismatch } from "~/modules/organization/invitations/invitation-email-mismatch";
import { InvitationEmailUnverified } from "~/modules/organization/invitations/invitation-email-unverified";
import { InvitationExpired } from "~/modules/organization/invitations/invitation-expired";
import { InvitationStart } from "~/modules/organization/invitations/invitation-start";
import {
  getInvitationStatus,
  hasEnded,
} from "~/modules/organization/invitations/lib/status";

export const generateMetadata = getMetadata({
  title: "organization:join.title",
  description: "organization:join.description",
});

export default async function JoinPage({
  searchParams,
}: {
  searchParams: Promise<{
    invitationId?: string;
    email?: string;
    inviteToken?: string;
  }>;
}) {
  const { invitationId, inviteToken, ...link } = await searchParams;
  // Anyone can write the link: only a real address is shown or passed on.
  const email = z.email().safeParse(link.email).data;

  const session = await getSession();

  if (!invitationId) {
    return <InvitationExpired isSignedIn={Boolean(session?.user)} />;
  }

  if (!session?.user) {
    const status = await getInvitationStatus({
      email,
      inviteToken,
      invitationId,
    });
    if (hasEnded(status)) {
      return <InvitationExpired isSignedIn={false} status={status} />;
    }
    return (
      <InvitationStart
        invitationId={invitationId}
        email={email}
        inviteToken={inviteToken}
        hasAccount={status === "account"}
      />
    );
  }

  const invitation = await getInvitation({ id: invitationId });

  if (invitation) {
    const { organization } = await handle(api.organizations[":id"].$get)({
      param: {
        id: invitation.organizationId,
      },
    });

    if (!organization) {
      return <InvitationExpired isSignedIn />;
    }

    return <Invitation invitation={invitation} organization={organization} />;
  }

  // Before any other advice: no account opens an invitation that has ended.
  const status = await getInvitationStatus({
    email,
    inviteToken,
    invitationId,
  });
  if (hasEnded(status)) {
    return <InvitationExpired isSignedIn status={status} />;
  }

  if (email && session.user.email !== email) {
    return (
      <InvitationEmailMismatch invitationId={invitationId} email={email} />
    );
  }

  if (!session.user.emailVerified) {
    return (
      <InvitationEmailUnverified
        invitationId={invitationId}
        email={session.user.email}
      />
    );
  }

  return <InvitationExpired isSignedIn />;
}
