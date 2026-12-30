import { notFound, redirect } from "next/navigation";
import * as z from "zod";

import { handle } from "@workspace/api/utils";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getInvitation, getSession } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { Invitation } from "~/modules/organization/invitations/invitation";
import { InvitationEmailMismatch } from "~/modules/organization/invitations/invitation-email-mismatch";
import { InvitationEmailUnverified } from "~/modules/organization/invitations/invitation-email-unverified";
import { InvitationExpired } from "~/modules/organization/invitations/invitation-expired";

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
  // Shown and passed on only when it is an address.
  const email = z.email().safeParse(link.email).data;

  if (!invitationId) {
    return notFound();
  }

  const session = await getSession();

  if (!session?.user) {
    const searchParams = new URLSearchParams();
    searchParams.set("invitationId", invitationId);
    if (email) searchParams.set("email", email);
    searchParams.set(
      "redirectTo",
      `${pathsConfig.auth.join}?${searchParams.toString()}`,
    );
    // Not in the way back: only creating the account needs it.
    if (inviteToken) searchParams.set("inviteToken", inviteToken);
    return redirect(`${pathsConfig.auth.login}?${searchParams.toString()}`);
  }

  const invitation = await getInvitation({ id: invitationId });

  if (invitation) {
    const { organization } = await handle(api.organizations[":id"].$get)({
      param: {
        id: invitation.organizationId,
      },
    });

    if (!organization) {
      return notFound();
    }

    return <Invitation invitation={invitation} organization={organization} />;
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

  return <InvitationExpired />;
}
