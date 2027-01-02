import { notFound, redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { ChannelsView } from "~/modules/channels/components/channels-view";
import {
  canAccessNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";

import env from "../../../../../../../env.config";

export const generateMetadata = getMetadata({
  title: "common:channels",
  description: "dashboard:channels.description",
});

export default async function ChannelsPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const [activeOrganization, session] = await Promise.all([
    getOrganization({ slug: organization }),
    getSession(),
  ]);

  if (!activeOrganization) {
    return notFound();
  }

  // The connections API is admin and above: send plain members home instead
  // of rendering a page whose every request answers 403.
  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  if (!canAccessNav("channels", toNavRole(member?.role))) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  // Off, the mailbox routes answer 404: do not ask them.
  return (
    <ChannelsView isMailboxOn={env.EMAIL_MAILBOX_OAUTH_ENABLED === true} />
  );
}
