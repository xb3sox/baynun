"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { normalizeSearchText } from "~/modules/common/records/normalize-search-text";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink } from "~/modules/common/turbo-link";

import { CreateOrganizationModal } from "./create-organization";

/** Every workspace of this person, one row each. */
export const OrganizationPicker = () => {
  const { t } = useTranslation(["organization", "common"]);
  const {
    data: workspaces,
    isPending,
    error,
    refetch,
  } = authClient.useListOrganizations();

  if (!workspaces && error) {
    return (
      <LoadErrorRow
        title={t("list.failed")}
        retryLabel={t("common:tryAgain")}
        onRetry={() => refetch()}
      />
    );
  }
  if (!workspaces && !isPending) return null;
  if (workspaces?.length === 0) {
    return (
      <EmptyState
        icon={<Icons.Building />}
        title={t("list.empty")}
        description={t("list.emptyHint")}
      />
    );
  }

  const names = workspaces?.map(({ name }) => sameName(name)) ?? [];
  /** Names that look alike are told apart by their address, and only they. */
  const isAlone = (name: string) =>
    names.filter((other) => other === sameName(name)).length === 1;

  return (
    <nav aria-label={t("list.label")}>
      <ul
        aria-busy={isPending}
        className="bg-card divide-border divide-y overflow-hidden rounded-xl border"
      >
        {!workspaces &&
          ["w-40", "w-28"].map((width) => (
            <li
              key={width}
              aria-hidden
              className="flex h-14 items-center gap-3 px-4"
            >
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className={`h-4 ${width}`} />
            </li>
          ))}
        {workspaces?.map((workspace) => (
          <li key={workspace.id}>
            <TurboLink
              href={pathsConfig.dashboard.organization(workspace.slug).index}
              className="hover:bg-muted/50 focus-visible:outline-ring flex min-h-14 items-center gap-3 px-4 py-2 text-sm transition-colors outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid motion-reduce:transition-none"
            >
              <WorkspaceLogo name={workspace.name} logo={workspace.logo} />
              <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-4">
                {/* The name cuts off at its own end, in either direction. */}
                <span className="flex min-w-0 font-medium sm:flex-1">
                  <bdi className="truncate">{workspace.name}</bdi>
                </span>
                {!isAlone(workspace.name) && (
                  <span className="text-muted-foreground truncate max-sm:text-[13px] sm:max-w-1/2">
                    <bdi dir="ltr">{workspace.slug}</bdi>
                  </span>
                )}
              </span>
              <Icons.ChevronRight
                aria-hidden
                className="text-muted-foreground size-4 shrink-0 rtl:-scale-x-100"
              />
            </TurboLink>
          </li>
        ))}
      </ul>
    </nav>
  );
};

/** "Rosecorner" and "Rose Corner" look the same in a hurry. */
const sameName = (name: string) =>
  normalizeSearchText(name).replace(/[^\p{L}\p{N}]/gu, "");

/** Beside the page title: a second business is rare, so it is one button. */
export const CreateWorkspaceButton = ({
  variant,
}: {
  readonly variant?: "outline";
}) => {
  const { t } = useTranslation("organization");
  return (
    <CreateOrganizationModal
      render={
        <Button type="button" variant={variant}>
          <Icons.Plus aria-hidden />
          {t("create.cta")}
        </Button>
      }
    />
  );
};
