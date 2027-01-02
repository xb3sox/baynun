import { WAITLIST_LAUNCH_BATCH_SIZE } from "@workspace/api/lib/waitlist-schema";
import { getWaitlistResponseSchema } from "@workspace/api/schema";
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
import { getTranslation } from "~/lib/i18n";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { formatDate } from "~/modules/common/records/format";
import { StatusBadge } from "~/modules/common/records/status-badge";

import { InviteButton, LaunchButton } from "./buttons";

// Where six columns cannot fit (a phone, or beside the sidebar), each entry
// stacks, with its status and button side by side.
const CELL =
  "whitespace-normal wrap-anywhere @max-3xl:col-span-2 @max-3xl:block @max-3xl:h-auto @max-3xl:py-1";

const TONES = {
  invited: "info",
  confirmed: "success",
  pending: "neutral",
} as const;

/** The waitlist (issue #582): invite confirmed stores, send the launch email. */
export async function WaitlistView() {
  const [{ t, i18n }, waitlist] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    handle(api.admin.waitlist.$get, { schema: getWaitlistResponseSchema })(),
  ]);

  const isEmpty = waitlist.entries.length === 0 && waitlist.total === 0;
  // Nothing to send and nothing to explain: no button. Invite-only keeps it,
  // switched off, with the reason.
  const canLaunch = waitlist.launchPending > 0 || waitlist.isInviteOnly;

  return (
    <>
      <PageHeader
        className="w-full"
        title={t("admin:waitlist.header.title")}
        // An empty list says so once, below.
        description={
          isEmpty
            ? undefined
            : t("admin:waitlist.summary", {
                total: waitlist.total,
                confirmed: waitlist.confirmed,
                pending: waitlist.launchPending,
              })
        }
        actions={
          canLaunch ? (
            <LaunchButton
              batch={Math.min(
                waitlist.launchPending,
                WAITLIST_LAUNCH_BATCH_SIZE,
              )}
              disabled={waitlist.launchPending === 0 || waitlist.isInviteOnly}
              describedBy={
                waitlist.isInviteOnly ? "launch-off-reason" : undefined
              }
            />
          ) : null
        }
      >
        {waitlist.isInviteOnly && (
          <p id="launch-off-reason" className="-mt-2 max-w-prose text-sm">
            {t("admin:waitlist.launch.inviteOnly")}
          </p>
        )}
      </PageHeader>

      {isEmpty ? (
        <EmptyState
          className="w-full"
          data-testid="waitlist-table"
          icon={<Icons.Mail />}
          title={t("admin:waitlist.empty")}
        />
      ) : (
        <div
          className="bg-card @container w-full overflow-hidden rounded-xl border"
          data-testid="waitlist-table"
        >
          <Table className="table-fixed @max-3xl:block">
            <TableCaption className="sr-only">
              {t("admin:waitlist.tableCaption")}
            </TableCaption>
            <TableHeader className="@max-3xl:sr-only">
              <TableRow>
                <TableHead className="w-1/4">
                  {t("admin:waitlist.columns.email")}
                </TableHead>
                <TableHead>{t("admin:waitlist.columns.store")}</TableHead>
                <TableHead>{t("admin:waitlist.columns.source")}</TableHead>
                <TableHead>{t("admin:waitlist.columns.joined")}</TableHead>
                <TableHead>{t("admin:waitlist.columns.status")}</TableHead>
                <TableHead className="w-44">
                  <span className="sr-only">
                    {t("admin:waitlist.columns.actions")}
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="@max-3xl:block">
              {waitlist.entries.map((entry) => {
                const status = entry.invitedAt
                  ? "invited"
                  : entry.confirmedAt
                    ? "confirmed"
                    : "pending";
                const source = [
                  entry.heardFrom,
                  entry.utmSource,
                  entry.utmCampaign,
                  entry.partnerCode,
                ]
                  .filter(Boolean)
                  .join(" / ");
                return (
                  <TableRow
                    key={entry.id}
                    className="@max-3xl:grid @max-3xl:grid-cols-[1fr_auto] @max-3xl:items-center @max-3xl:py-3"
                  >
                    <TableCell className={`${CELL} font-medium`}>
                      <bdi dir="ltr">{entry.email}</bdi>
                    </TableCell>
                    <TableCell className={CELL}>
                      <span className="block">
                        <bdi dir="ltr">{entry.storeUrl}</bdi>
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        {entry.platform}
                      </span>
                    </TableCell>
                    <TableCell
                      className={`${CELL} text-muted-foreground ${source ? "" : "@max-3xl:hidden"}`}
                    >
                      {source ? <bdi dir="ltr">{source}</bdi> : "-"}
                    </TableCell>
                    <TableCell className={`${CELL} text-muted-foreground`}>
                      {formatDate(entry.createdAt, i18n.language)}
                    </TableCell>
                    <TableCell className={`${CELL} @max-3xl:col-span-1`}>
                      <StatusBadge tone={TONES[status]}>
                        {t(`admin:waitlist.status.${status}`)}
                      </StatusBadge>
                    </TableCell>
                    <TableCell
                      className={`${CELL} text-end @max-3xl:col-span-1`}
                    >
                      {entry.confirmedAt ? (
                        <InviteButton
                          email={entry.email}
                          id={entry.id}
                          invited={entry.invitedAt !== null}
                        />
                      ) : (
                        <span className="sr-only">
                          {t("admin:waitlist.notConfirmed")}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
