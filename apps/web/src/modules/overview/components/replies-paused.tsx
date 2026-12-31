import { formatDate } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink } from "~/modules/common/turbo-link";

import type { Overview, T } from "./overview-parts";

/**
 * On Home while a monthly limit pauses the agent (#1129): which replies stop,
 * why, until when, and the way to Billing (every role can open it). Nothing
 * below the limit.
 */
export function RepliesPaused({
  t,
  locale,
  quota: { paused, resetsAt },
  billingHref,
}: {
  t: T;
  locale: string;
  quota: Pick<Overview["aiReplyQuota"], "paused" | "resetsAt">;
  billingHref: string;
}) {
  if (!paused) return null;
  return (
    // Part of the page, not an interruption: no `alert` role.
    <Alert
      role="region"
      aria-labelledby="replies-paused"
      data-testid="home-replies-paused"
    >
      <Icons.TriangleAlert aria-hidden className="!text-warning" />
      <AlertTitle className="line-clamp-none">
        <h2 id="replies-paused">{t(`home.paused.${paused}.title`)}</h2>
      </AlertTitle>
      <AlertDescription>
        <p>
          {t(`home.paused.${paused}.body`, {
            date: formatDate(resetsAt, locale, "UTC"),
          })}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          nativeButton={false}
          render={<TurboLink href={billingHref} />}
        >
          {t("home.paused.action")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
