"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { isolate } from "~/modules/common/records/format";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink } from "~/modules/common/turbo-link";

const COLUMNS = "minmax(0,1fr) auto";
const ROW = "min-h-14 md:min-h-14";

/** Plans belong to workspaces, so an empty personal page opens theirs. */
export const PersonalBillingEmpty = () => {
  const { t } = useTranslation(["auth", "common", "organization"]);
  const {
    data: workspaces,
    isPending,
    error,
    refetch,
  } = authClient.useListOrganizations();

  if (!workspaces && error) {
    return (
      <LoadErrorRow
        title={t("organization:list.failed")}
        retryLabel={t("common:tryAgain")}
        onRetry={() => void refetch()}
      />
    );
  }
  if (!isPending && !workspaces?.length) {
    return (
      <EmptyState
        data-testid="billing-empty"
        className="w-full max-w-180"
        icon={<Icons.CreditCard />}
        title={t("account.billing.empty.title")}
      >
        <Button
          variant="outline"
          nativeButton={false}
          render={<TurboLink href={pathsConfig.dashboard.user.index} />}
        >
          {t("account.billing.empty.workspaces")}
        </Button>
      </EmptyState>
    );
  }

  return (
    <div className="w-full max-w-180">
      <RecordList
        columns={COLUMNS}
        aria-label={t("organization:list.label")}
        aria-busy={isPending}
      >
        {!workspaces &&
          ["w-40", "w-28"].map((width) => (
            <RecordRow key={width} aria-hidden className={ROW}>
              <div className="flex items-center gap-3">
                <Skeleton className="size-8 rounded-lg" />
                <Skeleton className={`h-3 rounded-full ${width}`} />
              </div>
            </RecordRow>
          ))}
        {workspaces?.map(({ id, name, logo, slug }) => (
          <RecordRow key={id} className={ROW}>
            <div className="flex min-w-0 items-center gap-3">
              <WorkspaceLogo name={name} logo={logo} />
              <RecordLink
                // On the clipped box: a Latin name on an Arabic page clips at
                // its own end.
                dir="auto"
                aria-label={t("account.billing.empty.cta", {
                  name: isolate(name),
                })}
                render={
                  <TurboLink
                    href={
                      pathsConfig.dashboard.organization(slug).settings.billing
                    }
                  />
                }
              >
                {name}
              </RecordLink>
            </div>
            <RecordCell
              phone="end"
              aria-hidden
              className="flex items-center gap-1"
            >
              {t("account.billing.empty.open")}
              <Icons.ChevronRight className="size-4 rtl:-scale-x-100" />
            </RecordCell>
          </RecordRow>
        ))}
      </RecordList>
    </div>
  );
};
