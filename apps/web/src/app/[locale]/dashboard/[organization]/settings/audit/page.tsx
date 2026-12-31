import { notFound, redirect } from "next/navigation";

import { pathsConfig } from "~/config/paths";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import {
  canAccessNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { AuditLog } from "~/modules/organization/settings/audit-log";

export const generateMetadata = getMetadata({
  title: "common:auditLog",
  description: "organization:st.auditDescription",
});

/** Settings → Audit log (#1076): read-only, for owners and admins. */
export default async function AuditLogPage({
  params,
  searchParams,
}: {
  params: Promise<{ organization: string }>;
  searchParams: Promise<{ before?: string | string[] }>;
}) {
  const [{ organization }, { before }] = await Promise.all([
    params,
    searchParams,
  ]);
  const [activeOrganization, session] = await Promise.all([
    getOrganization({ slug: organization }),
    getSession(),
  ]);

  if (!activeOrganization) {
    return notFound();
  }

  const paths = pathsConfig.dashboard.organization(organization);
  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  if (!canAccessNav("audit", toNavRole(member?.role))) {
    return redirect(paths.index);
  }

  const { t } = await getTranslation({ ns: ["organization", "common"] });

  return (
    <>
      <SettingsHeading
        title={t("common:auditLog")}
        description={t("st.auditDescription")}
      />
      <AuditLog
        organizationId={activeOrganization.id}
        path={paths.settings.audit}
        before={typeof before === "string" ? before : undefined}
      />
    </>
  );
}
