import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { redirect } from "next/navigation";

import { MemberRole } from "@workspace/auth";
import { buttonVariants } from "@workspace/ui-web/button";
import { PermissionDenied } from "@workspace/ui-web/permission-denied";

import { pathsConfig } from "~/config/paths";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { AgreementPrompt } from "~/modules/agreement/agreement-prompt";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { TurboLink } from "~/modules/common/turbo-link";
import { ActiveOrganizationProvider } from "~/modules/organization/hooks/active-organization-context";
import { organization } from "~/modules/organization/lib/api";
import { setupAddress } from "~/modules/setup/address";
import { SetupFrame } from "~/modules/setup/setup-frame";
import { WorkspaceSetup } from "~/modules/setup/workspace-setup";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.create.title",
  description: "dashboard:agents.create.subtitle",
});

/** A new agent in a workspace that exists, and every step after creating it. */
export default async function WorkspaceSetupPage({
  params,
  searchParams,
}: {
  params: Promise<{ organization: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { organization: slug } = await params;
  const session = await getSession();
  if (!session?.user) {
    const target = new URLSearchParams({
      redirectTo: setupAddress(slug, await searchParams),
    });
    return redirect(`${pathsConfig.auth.login}?${target.toString()}`);
  }
  const activeOrganization = await getOrganization({ slug });
  if (!activeOrganization) return redirect(pathsConfig.dashboard.user.index);

  const { id, name, email } = session.user;
  const user = { id, name, email };
  const paths = pathsConfig.dashboard.organization(slug);
  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: id,
  });
  const role = toNavRole(member?.role);

  if (!canUseNav("admin", role)) {
    const { t } = await getTranslation({ ns: "dashboard" });
    return (
      <SetupFrame user={user} className="items-center justify-center pb-24">
        <h1 className="sr-only">{t("agents.create.title")}</h1>
        <PermissionDenied
          title={t("setup.denied.title")}
          description={t("setup.denied.description")}
        >
          <TurboLink href={paths.index} className={buttonVariants()}>
            {t("setup.live.home")}
          </TurboLink>
        </PermissionDenied>
      </SetupFrame>
    );
  }

  const queryClient = getQueryClient();
  for (const key of [{ slug }, { id: activeOrganization.id }]) {
    queryClient.setQueryData(
      organization.queries.get(key).queryKey,
      activeOrganization,
    );
  }
  const isOwner = !!member?.role.split(",").includes(MemberRole.OWNER);

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      {/* Never support staff signed in as the owner (#1031). */}
      {isOwner && !session.session.impersonatedBy && (
        <AgreementPrompt userId={id} />
      )}
      <ActiveOrganizationProvider organization={activeOrganization}>
        <WorkspaceSetup
          user={user}
          workspace={{
            id: activeOrganization.id,
            slug,
            name: activeOrganization.name,
          }}
          isOwner={isOwner}
        />
      </ActiveOrganizationProvider>
    </HydrationBoundary>
  );
}
