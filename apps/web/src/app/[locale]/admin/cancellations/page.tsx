import { getCancellationsResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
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
import { riyadhDate } from "~/modules/billing/invoices/format";
import { TurboLink } from "~/modules/common/turbo-link";

export const generateMetadata = getMetadata({
  title: "admin:cancellations.header.title",
  description: "admin:cancellations.header.description",
});

const COLUMNS = ["workspace", "reason", "outcome", "date", "winBack"] as const;

// Wrapping cells keep the table inside a 390px screen.
const CELL = "px-2 text-xs whitespace-normal break-words sm:px-4 sm:text-sm";

/**
 * Every cancel flow exit survey answer (issue #585), newest first: the
 * reason, the store's own text for "Something else", what it chose and
 * whether the win-back email went out.
 */
export default async function CancellationsPage() {
  const { t } = await getTranslation({ ns: ["common", "admin", "billing"] });
  const { rows } = await handle(api.admin.cancellations.$get, {
    schema: getCancellationsResponseSchema,
  })();

  const totals = new Map<(typeof rows)[number]["reason"], number>();
  for (const { reason } of rows)
    totals.set(reason, (totals.get(reason) ?? 0) + 1);
  const oldest = rows.at(-1);
  const newest = rows.at(0);
  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">
          {t("cancellations.header.title")}
        </h1>
        <p className="text-muted-foreground text-sm">
          {t("cancellations.description")}
        </p>
      </div>

      {oldest && newest && (
        <section className="rounded-lg border p-4">
          <h2 className="text-sm font-semibold">
            {t("admin:cancellations.sample", { total: rows.length })} ·{" "}
            <bdi dir="ltr">
              {riyadhDate(oldest.createdAt)} – {riyadhDate(newest.createdAt)}
            </bdi>
          </h2>
          <dl className="mt-3 grid gap-3 sm:grid-cols-2">
            {Array.from(totals)
              .sort((a, b) => b[1] - a[1])
              .map(([key, count]) => (
                <div key={key} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">
                    {t(`billing:settings.cancel.reasons.${key}`)}
                  </dt>
                  <dd className="tabular-nums">
                    <bdi>
                      {count} / {rows.length}
                    </bdi>{" "}
                    · <bdi>{Math.round((100 * count) / rows.length)}%</bdi>
                  </dd>
                </div>
              ))}
          </dl>
        </section>
      )}
      <div className="rounded-lg border" data-testid="admin-cancellations">
        <Table className="table-fixed">
          <TableCaption className="mt-0 caption-top p-3 text-start font-medium">
            {t("cancellations.tableCaption")}
          </TableCaption>
          <TableHeader>
            <TableRow>
              {COLUMNS.map((column) => (
                <TableHead key={column} className={CELL}>
                  {t(`cancellations.columns.${column}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={COLUMNS.length} className={CELL}>
                  {t("cancellations.empty")}
                </TableCell>
              </TableRow>
            )}
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className={cn(CELL, "align-top")}>
                  {row.workspaceName ? (
                    <TurboLink
                      href={pathsConfig.admin.organizations.organization(
                        row.workspaceId,
                      )}
                      className="underline-offset-4 hover:underline"
                    >
                      {row.workspaceName}
                    </TurboLink>
                  ) : (
                    t("cancellations.personal")
                  )}
                </TableCell>
                <TableCell className={cn(CELL, "align-top")}>
                  {t(`billing:settings.cancel.reasons.${row.reason}`)}
                  {row.details && (
                    <q className="text-muted-foreground mt-1 block">
                      <bdi>{row.details}</bdi>
                    </q>
                  )}
                </TableCell>
                <TableCell className={cn(CELL, "align-top")}>
                  <Badge
                    variant={
                      row.outcome === "downgraded" ? "secondary" : "outline"
                    }
                  >
                    {t(`cancellations.outcomes.${row.outcome}`)}
                  </Badge>
                </TableCell>
                <TableCell className={cn(CELL, "align-top font-mono")}>
                  {riyadhDate(row.createdAt)}
                </TableCell>
                <TableCell className={cn(CELL, "align-top")}>
                  {t(
                    `cancellations.winBack.${row.winBackResult ?? "pending"}`,
                    {
                      defaultValue: row.winBackResult ?? "",
                    },
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
