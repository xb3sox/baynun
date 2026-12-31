import {
  getHealthResponseSchema,
  getMarginsResponseSchema,
  getWaitlistResponseSchema,
} from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

interface Invoicing {
  enabled: boolean;
  problems: string[];
}

/**
 * What a platform admin has to act on, in one card. Each check fails on its
 * own, so one broken report never hides the others or claims a quiet day.
 */
export async function Attention({ invoicing }: { invoicing: Invoicing }) {
  const { t } = await getTranslation({ ns: ["common", "admin"] });

  const [health, margins, waitlist] = await Promise.allSettled([
    handle(api.admin.health.$get, { schema: getHealthResponseSchema })({
      query: { level: "at_risk" },
    }),
    handle(api.admin.margins.$get, { schema: getMarginsResponseSchema })({
      query: {},
    }),
    handle(api.admin.waitlist.$get, { schema: getWaitlistResponseSchema })(),
  ]);

  const atRisk = health.status === "fulfilled" && health.value.levels.at_risk;
  const isOverCap =
    margins.status === "fulfilled" && margins.value.overSpendCap;
  const pending =
    waitlist.status === "fulfilled" && waitlist.value.launchPending;

  const atRiskHref = `${pathsConfig.admin.health.index}?level=at_risk`;
  const items = [
    atRisk
      ? {
          id: "health",
          title: t("admin:home.attention.atRisk", { total: atRisk }),
          href: atRiskHref,
          action: t("admin:home.attention.review"),
        }
      : null,
    isOverCap
      ? {
          id: "margins",
          title: t("admin:margins.overCap.title"),
          href: pathsConfig.admin.margins.index,
          action: t("admin:home.attention.openMargins"),
        }
      : null,
    pending
      ? {
          id: "waitlist",
          title: t("admin:home.attention.waitlist", { total: pending }),
          href: pathsConfig.admin.waitlist.index,
          action: t("admin:home.attention.openWaitlist"),
        }
      : null,
    health.status === "rejected"
      ? {
          id: "health-failed",
          title: t("admin:home.attention.failedHealth"),
          href: atRiskHref,
          action: t("admin:home.attention.review"),
        }
      : null,
    margins.status === "rejected"
      ? {
          id: "margins-failed",
          title: t("admin:home.attention.failedMargins"),
          href: pathsConfig.admin.margins.index,
          action: t("admin:home.attention.openMargins"),
        }
      : null,
    waitlist.status === "rejected"
      ? {
          id: "waitlist-failed",
          title: t("admin:home.attention.failedWaitlist"),
          href: pathsConfig.admin.waitlist.index,
          action: t("admin:home.attention.openWaitlist"),
        }
      : null,
  ].filter((item) => item !== null);

  const isQuiet = items.length === 0 && invoicing.enabled;

  return (
    <section
      aria-labelledby="admin-attention-title"
      className="bg-card text-card-foreground flex w-full flex-col gap-4 rounded-xl border p-4 md:p-5"
    >
      <h2 id="admin-attention-title" className="text-base font-semibold">
        {t("admin:home.attention.title")}
      </h2>
      <ul className="divide-border divide-y">
        {isQuiet && (
          <Row
            icon={<Icons.CircleCheck className="text-success" />}
            title={t("admin:home.attention.none")}
          />
        )}
        {items.map((item) => (
          <Row
            key={item.id}
            icon={<Icons.TriangleAlert className="text-warning" />}
            title={item.title}
            action={
              <TurboLink
                href={item.href}
                className={buttonVariants({ variant: "outline" })}
              >
                {item.action}
              </TurboLink>
            }
          />
        ))}
        {invoicing.enabled ? (
          <Row
            data-testid="admin-invoicing-status"
            icon={<Icons.FileText className="text-muted-foreground" />}
            title={t("admin:home.invoicing.enabledTitle")}
          >
            <p>{t("admin:home.invoicing.enabledDescription")}</p>
          </Row>
        ) : (
          <Row
            data-testid="admin-invoicing-status"
            icon={<Icons.TriangleAlert className="text-destructive" />}
            title={t("admin:home.invoicing.title")}
          >
            <p>{t("admin:home.invoicing.description")}</p>
            <details className="group text-foreground">
              <summary className="focus-visible:outline-ring flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 font-medium focus-visible:outline-2 focus-visible:outline-solid max-md:py-3 [&::-webkit-details-marker]:hidden">
                {t("admin:home.invoicing.details")}
                <Icons.ChevronDown
                  aria-hidden
                  className="text-muted-foreground size-4 transition-transform duration-(--duration-micro) group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <ul className="list-disc ps-5 pt-1 wrap-anywhere">
                {invoicing.problems.map((name) => (
                  <li key={name}>
                    <code dir="ltr">{name}</code>
                  </li>
                ))}
              </ul>
            </details>
            <p>{t("admin:home.invoicing.reviewNote")}</p>
          </Row>
        )}
      </ul>
    </section>
  );
}

function Row({
  icon,
  title,
  action,
  children,
  ...props
}: Omit<React.ComponentProps<"li">, "title"> & {
  icon: React.ReactNode;
  title: string;
  action?: React.ReactNode;
}) {
  return (
    <li
      className="flex flex-col gap-2 py-3 text-sm first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-4"
      {...props}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span aria-hidden className="mt-0.5 shrink-0 [&_svg]:size-4">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="font-medium text-pretty">{title}</p>
          {children ? (
            <div className="text-muted-foreground flex flex-col gap-1 text-pretty">
              {children}
            </div>
          ) : null}
        </div>
      </div>
      {action ? <div className="shrink-0 *:max-sm:w-full">{action}</div> : null}
    </li>
  );
}
