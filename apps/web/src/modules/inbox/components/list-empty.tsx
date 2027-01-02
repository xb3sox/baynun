"use client";

import { useTranslation } from "@workspace/i18n";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import type { InboxView } from "../lib/state";

/** Why the list has no rows, and the one way on from there. */
export function ListEmpty({
  view,
  search,
  isFiltered,
  isFirstUse,
  agentsHref,
  onClear,
}: {
  view: InboxView;
  search: string;
  isFiltered: boolean;
  /** The workspace has never had a conversation. */
  isFirstUse: boolean;
  agentsHref: string;
  onClear: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const clear = (
    <Button variant="outline" onClick={onClear}>
      {t("records.clearFilters")}
    </Button>
  );
  if (search) {
    return (
      <EmptyState
        icon={<Icons.Search />}
        title={t("inbox.emptySearchTitle")}
        description={t("inbox.emptySearchDescription", { query: search })}
      >
        {clear}
      </EmptyState>
    );
  }
  if (isFiltered) {
    return (
      <EmptyState icon={<Icons.ListFilter />} title={t("inbox.filter.empty")}>
        {clear}
      </EmptyState>
    );
  }
  // The other views say what comes to them, in a new workspace too.
  if (isFirstUse && view === "open") {
    return (
      <>
        {/* From 1024 px the pane beside the list says it. */}
        <div className="lg:hidden">
          <FirstUse agentsHref={agentsHref} />
        </div>
        <p className="text-muted-foreground px-4 py-10 text-center text-sm max-lg:hidden">
          {t("inbox.emptyTitle")}
        </p>
      </>
    );
  }
  return (
    <EmptyState
      icon={view === "waiting" ? <Icons.CircleCheck /> : <Icons.Inbox />}
      title={t(
        view === "waiting" ? "inbox.emptyWaitingTitle" : "inbox.emptyTitle",
      )}
      description={t(`inbox.empty.${view}`)}
    />
  );
}

/** Before the first customer writes: what comes here, and what brings it. */
export function FirstUse({ agentsHref }: { agentsHref: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <EmptyState
      icon={<Icons.Inbox />}
      title={t("inbox.emptyTitle")}
      description={t("inbox.empty.open")}
    >
      <Link href={agentsHref} className={buttonVariants()}>
        {t("inbox.idle.goToAgents")}
      </Link>
    </EmptyState>
  );
}
