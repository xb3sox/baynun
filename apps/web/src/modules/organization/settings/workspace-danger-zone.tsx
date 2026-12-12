"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";

import { DangerZone } from "~/modules/common/layout/dashboard/settings-card";
import { organization } from "~/modules/organization/lib/api";

import { DeleteOrganization } from "./delete-organization";
import { LeaveOrganization } from "./leave-organization";

/**
 * The workspace page's one danger zone, last on the page (#292). Nothing
 * renders until the workspace loads, so no empty bordered box shows first.
 */
export const WorkspaceDangerZone = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation("common");
  const { data: activeOrganization } = useQuery(
    organization.queries.get({ id: organizationId }),
  );

  if (!activeOrganization) {
    return null;
  }

  return (
    <DangerZone title={t("dangerZone")}>
      <LeaveOrganization organizationId={organizationId} />
      <DeleteOrganization organizationId={organizationId} />
    </DangerZone>
  );
};
