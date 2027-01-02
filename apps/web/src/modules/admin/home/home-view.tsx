import * as z from "zod";

import { handle } from "@workspace/api/utils";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { ShareBar } from "@workspace/ui-web/share-bar";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Stat, StatStrip } from "@workspace/ui-web/stat-strip";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

import { Attention } from "./attention";
import { HomeCard, STAT, STRIP } from "./card";
import { Sources } from "./sources";

const FUNNEL_DAYS = 30;

/** Each is a share of the workspaces created in the period. */
const STEPS = [
  "workspaces",
  "withAgent",
  "withReadySource",
  "firstCitedAnswer",
] as const;

/** Not steps: a store can go live before its first cited answer. */
const OUTCOMES = ["activatedWithin24h", "live"] as const;

const DEMO = ["demoCreated", "demoChatted", "demoClaimed"] as const;

const SPLIT_COLUMNS = [
  "workspaces",
  "live",
  "activatedWithin24h",
  "paying",
] as const;

const SPLITS = ["bySource", "byUtmSource", "byPartner"] as const;

const CANCEL_REASONS = [
  "price",
  "not_enough_value",
  "missing_feature",
  "switching_tool",
  "other",
] as const;

const splitRowsSchema = z.array(
  z.object({
    key: z.string().nullable(),
    workspaces: z.number(),
    live: z.number(),
    activatedWithin24h: z.number(),
    paying: z.number(),
  }),
);

const funnelSchema = z.object({
  split: z.object({
    bySource: splitRowsSchema,
    byUtmSource: splitRowsSchema,
    byPartner: splitRowsSchema,
  }),
  workspaces: z.number(),
  withAgent: z.number(),
  withReadySource: z.number(),
  firstCitedAnswer: z.number(),
  activatedWithin24h: z.number(),
  live: z.number(),
  payingWorkspaces: z.number(),
  demoCreated: z.number(),
  demoChatted: z.number(),
  demoClaimed: z.number(),
  mrr: z.number(),
  cancellations: z.object({
    total: z.number(),
    downgraded: z.number(),
    byReason: z.record(z.enum(CANCEL_REASONS), z.number()),
  }),
});

const summarySchema = z.object({
  users: z.number(),
  organizations: z.number(),
  customers: z.number(),
  invoicing: z.object({
    enabled: z.boolean(),
    problems: z.array(z.string()),
  }),
});

const percent = (value: number, total: number) =>
  total > 0 ? (value / total) * 100 : 0;

/** The platform at a glance: counts, what needs an admin, then the trends. */
export async function HomeView() {
  const [{ t, i18n }, summary, funnel] = await Promise.all([
    getTranslation({ ns: ["common", "admin", "auth", "billing"] }),
    handle(api.admin.summary.$get, { schema: summarySchema })(),
    handle(api.admin.funnel.$get, { schema: funnelSchema })({
      query: { days: String(FUNNEL_DAYS) },
    }),
  ]);

  const format = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });
  const number = (value: number) => format.format(value);

  const counts = ["users", "organizations", "customers"] as const;
  const countLabels = {
    users: t("common:users"),
    // The same word as "Paying workspaces" beside it and the card below.
    organizations: t("admin:home.strip.workspaces"),
    customers: t("common:customers"),
  };
  const { cancellations } = funnel;
  const given = CANCEL_REASONS.filter(
    (reason) => cancellations.byReason[reason] > 0,
  ).sort((a, b) => cancellations.byReason[b] - cancellations.byReason[a]);
  const notGiven = CANCEL_REASONS.filter(
    (reason) => cancellations.byReason[reason] === 0,
  );
  const reasonLabel = (reason: (typeof CANCEL_REASONS)[number]) =>
    t(`billing:settings.cancel.reasons.${reason}`);

  return (
    <>
      {/* Even digits are for columns: here they give the 1 wide feet. */}
      <StatStrip className={cn("w-full max-md:grid-cols-6", STRIP)}>
        {counts.map((key) => (
          <Stat
            key={key}
            className={cn(
              STAT,
              "has-[a]:hover:bg-muted/50 max-md:col-span-2 max-md:not-first:border-s",
            )}
            label={countLabels[key]}
            value={
              <TurboLink
                href={pathsConfig.admin[key].index}
                aria-label={`${countLabels[key]}: ${number(summary[key])}`}
                className="focus-visible:after:outline-ring outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid"
              >
                {number(summary[key])}
              </TurboLink>
            }
          />
        ))}
        <Stat
          className={cn(STAT, "max-md:col-span-3 max-md:border-t")}
          label={t("admin:home.funnel.payingWorkspaces")}
          value={number(funnel.payingWorkspaces)}
        />
        <Stat
          className={cn(
            STAT,
            "max-md:col-span-3 max-md:border-s max-md:border-t",
          )}
          label={t("admin:home.strip.mrr")}
          value={number(funnel.mrr / 100)}
        />
      </StatStrip>

      <Attention invoicing={summary.invoicing} />

      <div className="grid w-full gap-6 lg:grid-cols-3">
        <HomeCard
          id="admin-funnel-title"
          title={t("admin:home.funnel.newTitle")}
          data-testid="admin-funnel"
          className="lg:col-span-2"
        >
          <ul className="flex flex-col gap-3">
            {STEPS.map((key) => (
              <li key={key}>
                <ShareBar
                  label={t(`admin:home.funnel.${key}`)}
                  value={number(funnel[key])}
                  percent={percent(funnel[key], funnel.workspaces)}
                />
              </li>
            ))}
          </ul>
          <Facts
            className="border-t pt-2"
            rows={OUTCOMES.map((key) => ({
              id: key,
              label: t(`admin:home.funnel.${key}`),
              value: number(funnel[key]),
            }))}
          />
        </HomeCard>

        <HomeCard
          id="admin-demo-title"
          title={t("admin:home.funnel.demoTitle")}
          className="lg:self-start"
        >
          <Facts
            className="-mt-2"
            rows={DEMO.map((key) => ({
              id: key,
              label: t(`admin:home.funnel.${key}`),
              value: number(funnel[key]),
            }))}
          />
          <TurboLink
            href={pathsConfig.admin.demo.index}
            className={cn(
              buttonVariants({ variant: "outline" }),
              "self-start max-sm:self-stretch",
            )}
          >
            {t("admin:home.funnel.openDemo")}
          </TurboLink>
        </HomeCard>

        <HomeCard
          id="admin-sources-title"
          title={t("admin:home.sources.title")}
          data-testid="admin-sources"
          className="lg:col-span-2"
        >
          <Sources
            label={t("admin:home.sources.splitLabel")}
            keyLabel={t("admin:home.sources.key")}
            emptyLabel={t("admin:home.sources.empty")}
            columns={SPLIT_COLUMNS.map((column) =>
              t(`admin:home.sources.${column}`),
            )}
            splits={SPLITS.map((split) => ({
              id: split,
              title: t(`admin:home.sources.${split}`),
              rows: funnel.split[split].map((row) => ({
                id: row.key ?? "",
                label:
                  row.key === null
                    ? t("admin:home.sources.none")
                    : split === "bySource"
                      ? t(`auth:register.heardFrom.options.${row.key}`, {
                          defaultValue: row.key,
                        })
                      : row.key,
                isCode: row.key !== null && split !== "bySource",
                values: SPLIT_COLUMNS.map((column) => number(row[column])),
              })),
            }))}
          />
        </HomeCard>

        <HomeCard
          id="admin-cancellations-title"
          title={t("admin:home.cancellations.title")}
          data-testid="admin-cancel-reasons"
          className="lg:self-start"
        >
          {cancellations.total === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("admin:home.cancellations.none")}
            </p>
          ) : (
            <>
              <p className="text-muted-foreground text-sm">
                {t("admin:home.cancellations.summary", {
                  total: number(cancellations.total),
                  downgraded: number(cancellations.downgraded),
                })}
              </p>
              <ul className="flex flex-col gap-3">
                {given.map((reason) => (
                  <li key={reason}>
                    <ShareBar
                      label={reasonLabel(reason)}
                      value={number(cancellations.byReason[reason])}
                      percent={percent(
                        cancellations.byReason[reason],
                        cancellations.total,
                      )}
                    />
                  </li>
                ))}
              </ul>
              {notGiven.length > 0 && given.length > 0 && (
                <p className="text-muted-foreground text-xs">
                  {t("admin:home.cancellations.noAnswers", {
                    reasons: notGiven
                      .map(reasonLabel)
                      .join(i18n.language.startsWith("ar") ? "، " : ", "),
                  })}
                </p>
              )}
            </>
          )}
          <TurboLink
            href={pathsConfig.admin.cancellations.index}
            className={cn(
              buttonVariants({ variant: "outline" }),
              "self-start max-sm:self-stretch",
            )}
          >
            {t("admin:home.cancellations.viewAll")}
          </TurboLink>
        </HomeCard>
      </div>
    </>
  );
}

/** Plain counts, each on its own line. */
function Facts({
  rows,
  className,
}: {
  rows: { id: string; label: string; value: string }[];
  className?: string;
}) {
  return (
    <dl className={cn("divide-border -mb-2 divide-y text-sm", className)}>
      {rows.map(({ id, label, value }) => (
        <div
          key={id}
          className="flex items-baseline justify-between gap-4 py-2"
        >
          <dt>{label}</dt>
          <dd className="font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The page's shape while the numbers load. */
export function HomeSkeleton({ label }: { label: string }) {
  return (
    <div role="status" className="flex w-full flex-col gap-6">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-36 w-full rounded-xl md:h-24" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <div className="grid w-full gap-6 lg:grid-cols-3">
        <Skeleton className="h-80 rounded-xl lg:col-span-2" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
    </div>
  );
}
