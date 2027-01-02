import { getCancellationsResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { numberLocale } from "@workspace/i18n";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import { SegmentedLink, SegmentedLinks } from "@workspace/ui-web/segmented";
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
import { TurboLink } from "~/modules/common/turbo-link";

const COLUMNS = ["workspace", "reason", "outcome", "winBack", "date"] as const;

// Where five columns cannot fit, an answer stacks: who and when, then why.
const CELL =
  "align-top py-3 whitespace-normal wrap-anywhere @max-3xl:block @max-3xl:h-auto @max-3xl:p-0";

/**
 * Every cancel flow exit survey answer (issue #585), newest first. The share
 * of each reason is also the filter.
 */
export async function CancellationsView({ reason }: { reason: string | null }) {
  const [{ t, i18n }, { rows }] = await Promise.all([
    getTranslation({ ns: ["common", "admin", "billing"] }),
    handle(api.admin.cancellations.$get, {
      schema: getCancellationsResponseSchema,
    })(),
  ]);

  if (rows.length === 0) {
    return (
      <EmptyState
        className="w-full"
        data-testid="admin-cancellations"
        icon={<Icons.CircleX />}
        title={t("admin:cancellations.empty")}
      />
    );
  }

  const locale = numberLocale(i18n.language);
  const number = new Intl.NumberFormat(locale, { numberingSystem: "latn" });
  const percent = new Intl.NumberFormat(locale, {
    numberingSystem: "latn",
    style: "percent",
    maximumFractionDigits: 0,
  });
  const date = new Intl.DateTimeFormat(i18n.language, {
    numberingSystem: "latn",
    calendar: "gregory",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Riyadh",
  });
  const day = (iso: string) => date.format(new Date(iso));

  const totals = new Map<(typeof rows)[number]["reason"], number>();
  for (const row of rows)
    totals.set(row.reason, (totals.get(row.reason) ?? 0) + 1);
  const reasons = [...totals].sort((a, b) => b[1] - a[1]);
  const selected = reasons.find(([key]) => key === reason)?.[0] ?? null;
  const shown = selected ? rows.filter((row) => row.reason === selected) : rows;
  const oldest = rows.at(-1);
  const newest = rows.at(0);

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      {/* Positioned, so the hidden share texts scroll with their links. */}
      <SegmentedLinks
        className="relative flex-wrap"
        label={t("admin:cancellations.columns.reason")}
      >
        <SegmentedLink
          isCurrent={selected === null}
          render={<TurboLink href={pathsConfig.admin.cancellations.index} />}
        >
          {t("admin:cancellations.all")}
          <span className="text-muted-foreground tabular-nums">
            {number.format(rows.length)}
          </span>
        </SegmentedLink>
        {reasons.map(([key, count]) => {
          const share = t("admin:cancellations.share", {
            percent: percent.format(count / rows.length),
          });
          return (
            <SegmentedLink
              key={key}
              isCurrent={selected === key}
              title={share}
              render={
                <TurboLink
                  href={`${pathsConfig.admin.cancellations.index}?reason=${key}`}
                />
              }
            >
              {t(`billing:settings.cancel.reasons.${key}`)}
              <span className="text-muted-foreground tabular-nums">
                {number.format(count)}
              </span>
              <span className="sr-only">{share}</span>
            </SegmentedLink>
          );
        })}
      </SegmentedLinks>

      {oldest && newest && (
        <p className="text-muted-foreground text-sm">
          {t("admin:cancellations.answers", {
            total: number.format(rows.length),
          })}
          {" · "}
          <bdi>{day(oldest.createdAt)}</bdi>
          {day(oldest.createdAt) !== day(newest.createdAt) && (
            <>
              {" – "}
              <bdi>{day(newest.createdAt)}</bdi>
            </>
          )}
        </p>
      )}

      <div
        className="bg-card @container w-full overflow-hidden rounded-xl border"
        data-testid="admin-cancellations"
      >
        <Table className="table-fixed @max-3xl:block">
          <TableCaption className="sr-only">
            {t("admin:cancellations.tableCaption")}
          </TableCaption>
          <TableHeader className="@max-3xl:sr-only">
            <TableRow>
              {COLUMNS.map((column) => (
                <TableHead
                  key={column}
                  className={column === "reason" ? "w-2/5" : undefined}
                >
                  {t(`admin:cancellations.columns.${column}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody className="@max-3xl:block">
            {shown.map((row) => (
              <TableRow
                key={row.id}
                className="@max-3xl:grid @max-3xl:grid-cols-[minmax(0,1fr)_auto] @max-3xl:gap-x-3 @max-3xl:gap-y-1 @max-3xl:p-4"
              >
                <TableCell className={`${CELL} font-medium`}>
                  {row.workspaceName ? (
                    <TurboLink
                      href={pathsConfig.admin.organizations.organization(
                        row.workspaceId,
                      )}
                      className="underline-offset-4 hover:underline"
                    >
                      <bdi>{row.workspaceName}</bdi>
                    </TurboLink>
                  ) : (
                    t("admin:cancellations.personal")
                  )}
                </TableCell>
                <TableCell className={`${CELL} @max-3xl:col-span-2`}>
                  {t(`billing:settings.cancel.reasons.${row.reason}`)}
                  {row.details && (
                    <span
                      dir="auto"
                      className="text-muted-foreground mt-0.5 block text-start text-[0.8125rem] whitespace-pre-wrap"
                    >
                      {row.details}
                    </span>
                  )}
                </TableCell>
                <TableCell className={CELL}>
                  {t(`admin:cancellations.outcomes.${row.outcome}`)}
                </TableCell>
                <TableCell
                  className={`${CELL} text-muted-foreground @max-3xl:text-end`}
                >
                  <span className="hidden @max-3xl:inline">
                    {t("admin:cancellations.columns.winBack")}
                    {": "}
                  </span>
                  {t(
                    `admin:cancellations.winBack.${row.winBackResult ?? "pending"}`,
                    { defaultValue: row.winBackResult ?? "" },
                  )}
                </TableCell>
                <TableCell
                  className={`${CELL} text-muted-foreground @max-3xl:col-start-2 @max-3xl:row-start-1 @max-3xl:text-end`}
                >
                  <time dateTime={row.createdAt}>{day(row.createdAt)}</time>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
