"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";
import { RecordHeader } from "~/modules/admin/users/table/record";
import { RowMenu } from "~/modules/common/records/row-menu";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";

import { DeleteOrganization } from "./actions/delete";

interface OrganizationHeaderProps {
  readonly id: string;
}

export const OrganizationHeader = ({ id }: OrganizationHeaderProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const { data: organization } = useQuery(
    admin.queries.organizations.get({ id }),
  );
  const [isDeleting, setIsDeleting] = useState(false);

  if (!organization) return null;

  return (
    <>
      <RecordHeader
        backHref={pathsConfig.admin.organizations.index}
        backLabel={t("common:organizations")}
        leading={
          <WorkspaceLogo
            name={organization.name}
            logo={organization.logo}
            size={56}
          />
        }
        title={<bdi>{organization.name}</bdi>}
        description={
          <bdi dir="ltr" className="wrap-anywhere">
            /{organization.slug}
          </bdi>
        }
        isMenuOnly
        actions={
          <RowMenu name={organization.name}>
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setIsDeleting(true)}
            >
              {t("admin:organizations.organization.delete.action")}
            </DropdownMenuItem>
          </RowMenu>
        }
      />
      <DeleteOrganization
        organization={organization}
        open={isDeleting}
        onOpenChange={setIsDeleting}
      />
    </>
  );
};
