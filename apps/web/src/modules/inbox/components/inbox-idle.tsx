"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox } from "../lib/api";
import { viewCountLabel } from "../lib/state";
import { FirstUse } from "./list-empty";

/**
 * Beside the list while no conversation is open: the customer who has waited
 * longest is one press away. With nobody waiting, how to move through the
 * list; before the first conversation, where they will come from.
 */
export function InboxIdle({
  organizationId,
  hrefOf,
  agentsHref,
}: {
  organizationId: string;
  hrefOf: (conversationId: string) => string;
  agentsHref: string;
}) {
  const { t } = useTranslation("dashboard");
  const { data } = useQuery(inbox.queries.counts(organizationId));
  const counts = data?.counts;
  const isWaiting = (counts?.waiting ?? 0) > 0;
  const waitingQuery = useInfiniteQuery({
    ...inbox.queries.conversations({
      organizationId,
      view: "waiting",
      search: "",
    }),
    enabled: isWaiting,
  });
  if (!counts) return null;
  if (counts.open + counts.closed === 0) {
    return <FirstUse agentsHref={agentsHref} />;
  }
  const longest = waitingQuery.data?.pages
    .flatMap((page) => page.conversations)
    .filter((row) => row.status === "waiting")
    .toSorted((a, b) =>
      (a.waitingSince ?? a.lastMessageAt).localeCompare(
        b.waitingSince ?? b.lastMessageAt,
      ),
    )[0];
  if (isWaiting) {
    return (
      <EmptyState
        icon={<Icons.ClockFading className="text-warning" />}
        title={t("inbox.idle.waiting", {
          count: viewCountLabel(counts.waiting),
        })}
        className="min-h-48"
      >
        {longest ? (
          <Link href={hrefOf(longest.id)} className={buttonVariants()}>
            {t("inbox.idle.openLongest")}
          </Link>
        ) : null}
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={<Icons.Inbox />}
      title={t("inbox.selectTitle")}
      description={t("inbox.selectDescription")}
    />
  );
}
