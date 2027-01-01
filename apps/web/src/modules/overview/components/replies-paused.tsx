import { formatDate } from "@workspace/i18n";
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
    <section
      aria-labelledby="replies-paused"
      data-testid="home-replies-paused"
      className="border-destructive/25 bg-destructive/5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-3 text-sm md:px-5"
    >
      <Icons.TriangleAlert
        aria-hidden
        className="text-destructive mt-0.5 size-4 shrink-0 self-start"
      />
      <div className="min-w-0 flex-1">
        <h2 id="replies-paused" className="font-medium">
          {t(`home.paused.${paused}.title`)}
        </h2>
        <p className="text-pretty">
          {t(`home.paused.${paused}.body`, {
            date: formatDate(resetsAt, locale, "UTC"),
          })}
        </p>
      </div>
      <TurboLink
        href={billingHref}
        className="focus-visible:outline-ring flex min-h-9 items-center rounded-md font-medium underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:min-h-11"
      >
        {t("home.paused.action")}
      </TurboLink>
    </section>
  );
}
