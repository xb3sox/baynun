import * as z from "zod";

import { handle } from "@workspace/api/utils";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { buttonVariants } from "@workspace/ui-web/button";
import {
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";

export const generateMetadata = getMetadata({
  title: "admin:home.header.title",
  description: "admin:home.header.description",
});

const FUNNEL_DAYS = 30;

const FUNNEL_STEPS = [
  "workspaces",
  "withAgent",
  "withReadySource",
  "firstCitedAnswer",
  "activatedWithin24h",
  "live",
  "payingWorkspaces",
  "demoCreated",
  "demoChatted",
  "demoClaimed",
] as const;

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

// Wrapping cells keep the split tables inside a 390px screen, no scrolling.
const CELL = "px-2 text-xs whitespace-normal break-words sm:px-4 sm:text-sm";

const splitRowsSchema = z.array(
  z.object({
    key: z.string().nullable(),
    workspaces: z.number(),
    live: z.number(),
    activatedWithin24h: z.number(),
    paying: z.number(),
  }),
);

const adminFunnelSchema = z.object({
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

export default async function AdminPage() {
  const { t, i18n } = await getTranslation({
    ns: ["common", "admin", "auth", "billing"],
  });

  const adminSummarySchema = z.object({
    users: z.number(),
    organizations: z.number(),
    customers: z.number(),
    invoicing: z.object({
      enabled: z.boolean(),
      problems: z.array(z.string()),
    }),
  });

  const data = await handle(api.admin.summary.$get, {
    schema: adminSummarySchema,
  })();

  const funnel = await handle(api.admin.funnel.$get, {
    schema: adminFunnelSchema,
  })({ query: { days: String(FUNNEL_DAYS) } });

  const cards = ["users", "organizations", "customers"] as const;
  const number = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });

  const { invoicing } = data;

  return (
    <>
      <Alert
        variant={invoicing.enabled ? "default" : "destructive"}
        data-testid="admin-invoicing-status"
      >
        <Icons.FileText aria-hidden />
        <AlertTitle className="line-clamp-none">
          {invoicing.enabled
            ? t("home.invoicing.enabledTitle")
            : t("home.invoicing.title")}
        </AlertTitle>
        <AlertDescription>
          {invoicing.enabled ? (
            <p>{t("home.invoicing.enabledDescription")}</p>
          ) : (
            <>
              <p>{t("home.invoicing.description")}</p>
              <details>
                <summary className="cursor-pointer py-3 font-medium underline underline-offset-4">
                  {t("home.invoicing.details")}
                </summary>
                <ul className="list-disc ps-5 wrap-anywhere">
                  {invoicing.problems.map((name) => (
                    <li key={name}>
                      <code dir="ltr">{name}</code>
                    </li>
                  ))}
                </ul>
              </details>
              <p>{t("home.invoicing.reviewNote")}</p>
            </>
          )}
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-x-5">
        <TurboLink
          className="text-primary inline-flex min-h-11 items-center underline"
          href={`${pathsConfig.admin.health.index}?level=at_risk`}
        >
          {t("admin:home.atRisk")}
        </TurboLink>
        <TurboLink
          className="text-primary inline-flex min-h-11 items-center underline"
          href={pathsConfig.admin.waitlist.index}
        >
          {t("admin:waitlist.header.title")}
        </TurboLink>
      </div>
      <nav className="@container/stats w-full">
        <ul className="grid grid-cols-1 gap-4 @lg/stats:grid-cols-2 @2xl/stats:grid-cols-3">
          {cards.map((key) => (
            <li key={key}>
              <TurboLink
                href={pathsConfig.admin[key].index}
                className={cn(
                  buttonVariants({ variant: "outline" }),
                  "text-muted-foreground h-full w-full flex-col items-start justify-between gap-3 p-0",
                )}
              >
                <CardHeader className="w-full">
                  <div className="flex w-full items-center justify-between gap-3">
                    <CardTitle className="text-foreground truncate leading-tight">
                      {t(`common:${key}`)}
                    </CardTitle>
                    <Icons.ChevronRight className="mt-0.5 size-4 rtl:-scale-x-100" />
                  </div>
                  <CardDescription className="whitespace-normal">
                    {t(`home.summary.${key}`)}
                  </CardDescription>
                </CardHeader>

                <CardFooter>
                  <span className="text-foreground font-mono text-4xl font-bold tracking-tight">
                    {number.format(data[key])}
                  </span>
                </CardFooter>
              </TurboLink>
            </li>
          ))}
        </ul>
      </nav>
      <section
        aria-labelledby="admin-funnel-title"
        data-testid="admin-funnel"
        className="flex flex-col gap-3"
      >
        <div>
          <h2 id="admin-funnel-title" className="text-lg font-semibold">
            {t("home.funnel.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("home.funnel.description")}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {FUNNEL_STEPS.map((key) => (
            <div key={key} className="rounded-lg border p-4">
              <dt className="text-muted-foreground text-sm">
                {t(`home.funnel.${key}`)}
              </dt>
              <dd className="font-mono text-2xl font-bold">
                {number.format(funnel[key])}
              </dd>
            </div>
          ))}
          <div className="rounded-lg border p-4">
            <dt className="text-muted-foreground text-sm">
              {t("home.funnel.mrr")}
            </dt>
            <dd className="font-mono text-2xl font-bold">
              {number.format(funnel.mrr / 100)}
            </dd>
          </div>
        </dl>
      </section>
      <section
        aria-labelledby="admin-sources-title"
        data-testid="admin-sources"
        className="flex w-full flex-col gap-3"
      >
        <div>
          <h2 id="admin-sources-title" className="text-lg font-semibold">
            {t("home.sources.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("home.sources.description")}
          </p>
        </div>
        {SPLITS.map((split) => (
          <div key={split} className="rounded-lg border">
            <Table className="table-fixed">
              <TableCaption className="mt-0 caption-top p-3 text-start font-medium">
                {t(`home.sources.${split}`)}
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead className={CELL}>
                    {t("home.sources.key")}
                  </TableHead>
                  {SPLIT_COLUMNS.map((column) => (
                    <TableHead key={column} className={cn(CELL, "text-end")}>
                      {t(`home.sources.${column}`)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {funnel.split[split].length === 0 && (
                  <TableRow>
                    <TableCell colSpan={SPLIT_COLUMNS.length + 1}>
                      {t("home.sources.empty")}
                    </TableCell>
                  </TableRow>
                )}
                {funnel.split[split].map((row) => (
                  <TableRow key={row.key ?? ""}>
                    <TableCell className={CELL}>
                      {row.key === null ? (
                        t("home.sources.none")
                      ) : split === "bySource" ? (
                        t(`auth:register.heardFrom.options.${row.key}`, {
                          defaultValue: row.key,
                        })
                      ) : (
                        <bdi dir="ltr">{row.key}</bdi>
                      )}
                    </TableCell>
                    {SPLIT_COLUMNS.map((column) => (
                      <TableCell
                        key={column}
                        className={cn(CELL, "text-end font-mono")}
                      >
                        {number.format(row[column])}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ))}
      </section>
      <section
        aria-labelledby="admin-cancellations-title"
        data-testid="admin-cancel-reasons"
        className="flex w-full flex-col gap-3"
      >
        <div>
          <h2 id="admin-cancellations-title" className="text-lg font-semibold">
            {t("home.cancellations.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("home.cancellations.description")}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="rounded-lg border p-4">
            <dt className="text-muted-foreground text-sm">
              {t("home.cancellations.total")}
            </dt>
            <dd className="font-mono text-2xl font-bold">
              {number.format(funnel.cancellations.total)}
            </dd>
          </div>
          <div className="rounded-lg border p-4">
            <dt className="text-muted-foreground text-sm">
              {t("home.cancellations.downgraded")}
            </dt>
            <dd className="font-mono text-2xl font-bold">
              {number.format(funnel.cancellations.downgraded)}
            </dd>
          </div>
        </dl>
        <div className="rounded-lg border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className={CELL}>
                  {t("home.cancellations.reason")}
                </TableHead>
                <TableHead className={cn(CELL, "text-end")}>
                  {t("home.cancellations.count")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {CANCEL_REASONS.map((reason) => (
                <TableRow key={reason}>
                  <TableCell className={CELL}>
                    {t(`billing:settings.cancel.reasons.${reason}`)}
                  </TableCell>
                  <TableCell className={cn(CELL, "text-end font-mono")}>
                    {number.format(funnel.cancellations.byReason[reason])}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <TurboLink
          href={pathsConfig.admin.cancellations.index}
          className={cn(buttonVariants({ variant: "outline" }), "self-start")}
        >
          {t("home.cancellations.viewAll")}
        </TurboLink>
      </section>
    </>
  );
}
