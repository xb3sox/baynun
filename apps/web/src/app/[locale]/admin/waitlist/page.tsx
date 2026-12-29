import { WAITLIST_LAUNCH_BATCH_SIZE } from "@workspace/api/lib/waitlist-schema";
import { getWaitlistResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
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

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { InviteButton, LaunchButton } from "~/modules/admin/waitlist/buttons";

export const generateMetadata = getMetadata({
  title: "admin:waitlist.header.title",
  description: "admin:waitlist.header.description",
});

// Where six columns cannot fit (a phone, or beside the sidebar), each entry
// stacks, with its status and button side by side.
const CELL =
  "px-2 text-xs whitespace-normal break-words sm:px-4 sm:text-sm @max-3xl:col-span-2 @max-3xl:block @max-3xl:py-1 rtl:@max-3xl:text-right";

/** The waitlist (issue #582): invite confirmed stores, send the launch email. */
export default async function WaitlistPage() {
  const { t, i18n } = await getTranslation({ ns: ["common", "admin"] });
  const waitlist = await handle(api.admin.waitlist.$get, {
    schema: getWaitlistResponseSchema,
  })();

  const date = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    numberingSystem: "latn",
    calendar: "gregory",
  });

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">
            {t("admin:waitlist.header.title")}
          </h1>
          <p className="text-muted-foreground text-sm">
            {t("admin:waitlist.summary", {
              total: waitlist.total,
              confirmed: waitlist.confirmed,
              pending: waitlist.launchPending,
            })}
          </p>
          {waitlist.isInviteOnly && (
            <p className="mt-1 max-w-prose text-sm">
              {t("admin:waitlist.launch.inviteOnly")}
            </p>
          )}
        </div>
        <LaunchButton
          batch={Math.min(waitlist.launchPending, WAITLIST_LAUNCH_BATCH_SIZE)}
          disabled={waitlist.launchPending === 0 || waitlist.isInviteOnly}
        />
      </div>

      <div
        className="@container w-full rounded-lg border"
        data-testid="waitlist-table"
      >
        <Table className="table-fixed @max-3xl:block">
          <TableCaption className="mt-0 caption-top p-3 text-start font-medium @max-3xl:block">
            {t("admin:waitlist.tableCaption")}
          </TableCaption>
          <TableHeader className="@max-3xl:sr-only">
            <TableRow>
              <TableHead className={`${CELL} w-1/4`}>
                {t("admin:waitlist.columns.email")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:waitlist.columns.store")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:waitlist.columns.source")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:waitlist.columns.joined")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:waitlist.columns.status")}
              </TableHead>
              <TableHead className={`${CELL} w-40`}>
                {t("admin:waitlist.columns.actions")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="@max-3xl:block">
            {waitlist.entries.length === 0 && (
              <TableRow className="@max-3xl:block">
                <TableCell colSpan={6} className={CELL}>
                  {t("admin:waitlist.empty")}
                </TableCell>
              </TableRow>
            )}
            {waitlist.entries.map((entry) => (
              <TableRow
                key={entry.id}
                className="@max-3xl:grid @max-3xl:grid-cols-[1fr_auto] @max-3xl:items-center @max-3xl:py-2"
              >
                <TableCell className={CELL} dir="ltr">
                  {entry.email}
                </TableCell>
                <TableCell className={CELL}>
                  <span dir="ltr" className="block">
                    {entry.storeUrl}
                  </span>
                  <span className="text-muted-foreground block text-xs">
                    {entry.platform}
                  </span>
                </TableCell>
                <TableCell className={`${CELL} font-mono`} dir="ltr">
                  {[
                    entry.heardFrom,
                    entry.utmSource,
                    entry.utmCampaign,
                    entry.partnerCode,
                  ]
                    .filter(Boolean)
                    .join(" / ") || "-"}
                </TableCell>
                <TableCell className={CELL}>
                  {date.format(entry.createdAt)}
                </TableCell>
                <TableCell className={`${CELL} @max-3xl:col-span-1`}>
                  <Badge variant={entry.confirmedAt ? "default" : "outline"}>
                    {t(
                      `admin:waitlist.status.${
                        entry.invitedAt
                          ? "invited"
                          : entry.confirmedAt
                            ? "confirmed"
                            : "pending"
                      }`,
                    )}
                  </Badge>
                </TableCell>
                <TableCell className={`${CELL} @max-3xl:col-span-1`}>
                  {entry.confirmedAt ? (
                    <InviteButton
                      email={entry.email}
                      id={entry.id}
                      invited={entry.invitedAt !== null}
                    />
                  ) : (
                    <span className="text-muted-foreground text-xs">
                      {t("admin:waitlist.notConfirmed")}
                    </span>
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
