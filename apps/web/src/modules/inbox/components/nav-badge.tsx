"use client";

import { skipToken, useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Count } from "@workspace/ui-web/count";

import { inbox } from "../lib/api";
import { formatBadgeCount } from "../lib/format";

import type { NavBadge } from "~/modules/common/layout/dashboard/sidebar/types";

/**
 * A nav item's live count: conversations waiting for a human on Inbox. The
 * layout seeds the counts query on the server, so the first paint and
 * hydration agree; the query then polls (paused while the tab is hidden).
 * Null for an empty queue or before any data. `label` is screen-reader text
 * read right after the item's title ("Inbox" + "3 waiting"), so the accessible
 * name comes from content and always contains the visible title; the
 * visible pill is decorative.
 */
export function useNavBadge(
  badge: NavBadge | undefined,
  organizationId: string | undefined,
): { text: string; label: string } | null {
  const { t, i18n } = useTranslation("common");
  const enabled = badge === "inbox" && Boolean(organizationId);
  const { data } = useQuery(
    enabled && organizationId
      ? inbox.queries.counts(organizationId)
      : { queryKey: ["nav-badge", "none"], queryFn: skipToken },
  );
  const waiting = enabled ? (data?.counts.waiting ?? 0) : 0;
  if (waiting <= 0) return null;
  const text = formatBadgeCount(waiting, i18n.language);
  return {
    text,
    label: t("inboxWaitingSuffix", { count: waiting, formatted: text }),
  };
}

export function NavBadgePill({ text }: { text: string }) {
  return (
    <Count
      aria-hidden
      data-slot="inbox-nav-badge"
      className="ms-auto group-data-[collapsible=icon]:hidden"
    >
      {text}
    </Count>
  );
}
