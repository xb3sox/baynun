import * as z from "zod";

import { handle } from "@workspace/api/utils";
import { EmptyState } from "@workspace/ui-web/empty-state";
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

import { api } from "~/lib/api/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import { formatDate } from "~/modules/common/records/format";
import { StatusBadge } from "~/modules/common/records/status-badge";
import { demoPath } from "~/modules/marketing/demo/links";

import { CopyButton } from "./copy-button";

const demosSchema = z.object({
  demos: z.array(
    z.object({
      id: z.string(),
      token: z.string(),
      storeUrl: z.string(),
      domain: z.string(),
      origin: z.enum(["public", "sales"]),
      expiresAt: z.coerce.date(),
      firstChattedAt: z.coerce.date().nullable(),
      claimedAt: z.coerce.date().nullable(),
      createdAt: z.coerce.date(),
      hasAgent: z.boolean(),
    }),
  ),
});

type DemoRow = z.infer<typeof demosSchema>["demos"][number];

const statusOf = (demo: DemoRow, now: Date) => {
  if (demo.claimedAt) return "claimed";
  if (!demo.hasAgent || demo.expiresAt <= now) return "expired";
  return demo.firstChattedAt ? "chatted" : "new";
};

const TONES = {
  claimed: "success",
  chatted: "info",
  new: "neutral",
  expired: "neutral",
} as const;

// Where five columns cannot fit, a demo stacks with its status and link last.
const CELL =
  "whitespace-normal wrap-anywhere @max-2xl:block @max-2xl:h-auto @max-2xl:p-0";

export async function DemoView() {
  const [{ t, i18n }, locale, { demos }] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    getLocale(),
    handle(api.admin.demo.$get, { schema: demosSchema })(),
  ]);
  const now = new Date();

  if (demos.length === 0) {
    return (
      <EmptyState
        className="w-full"
        data-testid="demo-table"
        icon={<Icons.Store />}
        title={t("admin:demo.empty")}
      />
    );
  }

  return (
    <div
      className="bg-card @container w-full overflow-hidden rounded-xl border"
      data-testid="demo-table"
    >
      <Table className="table-fixed @max-2xl:block">
        <TableCaption className="sr-only">
          {t("admin:demo.tableCaption")}
        </TableCaption>
        <TableHeader className="@max-2xl:sr-only">
          <TableRow>
            <TableHead className="w-1/3">
              {t("admin:demo.columns.store")}
            </TableHead>
            <TableHead>{t("admin:demo.columns.origin")}</TableHead>
            <TableHead>{t("admin:demo.columns.created")}</TableHead>
            <TableHead>{t("admin:demo.columns.status")}</TableHead>
            <TableHead className="w-40">
              {t("admin:demo.columns.link")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-2xl:block">
          {demos.map((demo) => {
            const status = statusOf(demo, now);
            const isLive = status === "new" || status === "chatted";
            return (
              <TableRow
                key={demo.id}
                className="@max-2xl:grid @max-2xl:grid-cols-[minmax(0,1fr)_auto] @max-2xl:items-center @max-2xl:gap-x-3 @max-2xl:gap-y-1.5 @max-2xl:p-4"
              >
                <TableCell className={`${CELL} font-medium`}>
                  <bdi dir="ltr">{demo.domain}</bdi>
                </TableCell>
                <TableCell
                  className={`${CELL} text-muted-foreground @max-2xl:col-start-1`}
                >
                  {t(`admin:demo.origin.${demo.origin}`)}
                </TableCell>
                <TableCell
                  className={`${CELL} @max-2xl:col-start-1 @max-2xl:text-xs`}
                >
                  <time dateTime={demo.createdAt.toISOString()}>
                    {formatDate(demo.createdAt, i18n.language)}
                  </time>
                  <span className="text-muted-foreground block text-xs">
                    {t("admin:demo.expiry", {
                      date: formatDate(demo.expiresAt, i18n.language),
                    })}
                  </span>
                </TableCell>
                <TableCell
                  className={`${CELL} @max-2xl:col-start-2 @max-2xl:row-start-1 @max-2xl:text-end`}
                >
                  <StatusBadge tone={TONES[status]}>
                    {t(`admin:demo.status.${status}`)}
                  </StatusBadge>
                </TableCell>
                <TableCell
                  className={`${CELL} @max-2xl:col-start-2 @max-2xl:row-start-3 @max-2xl:text-end`}
                >
                  {isLive ? (
                    <CopyButton
                      path={`/${locale}${demoPath(demo.token)}?utm_source=demo&utm_campaign=${demo.origin}`}
                      label={t("admin:demo.copy")}
                      name={demo.domain}
                    />
                  ) : (
                    <span className="text-muted-foreground @max-2xl:hidden">
                      -
                    </span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
