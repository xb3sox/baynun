import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink } from "~/modules/common/turbo-link";

import type { T } from "~/modules/overview/components/overview-parts";

/** Nothing to count yet. Who may not create an agent hears who can. */
export function NoAgent({ t, href }: { t: T; href: string | null }) {
  return (
    <EmptyState
      data-testid="analytics-empty"
      icon={<Icons.ChartNoAxesGantt />}
      title={t("analytics.empty.noAgent.title")}
      description={t(
        href ? "analytics.empty.noAgent.body" : "analytics.empty.noAgent.ask",
      )}
    >
      {href ? (
        <Button nativeButton={false} render={<TurboLink href={href} />}>
          {t("analytics.empty.noAgent.action")}
        </Button>
      ) : null}
    </EmptyState>
  );
}

/**
 * An agent, but no conversation in the period. A workspace that never had one
 * is sent to the setup, any other one to a longer period.
 */
export function NoConversations({
  t,
  setupHref,
  widenHref,
}: {
  t: T;
  setupHref: string | null;
  widenHref: string | null;
}) {
  const action = setupHref
    ? { href: setupHref, label: t("analytics.empty.noData.setup") }
    : widenHref
      ? { href: widenHref, label: t("analytics.empty.noData.widen") }
      : null;
  return (
    <EmptyState
      data-testid="analytics-empty"
      icon={<Icons.ChartNoAxesGantt />}
      title={t("analytics.empty.noData.title")}
      description={t("analytics.empty.noData.body")}
    >
      {action ? (
        <Button nativeButton={false} render={<TurboLink href={action.href} />}>
          {action.label}
        </Button>
      ) : null}
    </EmptyState>
  );
}
