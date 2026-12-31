import { gregorianLocale, isKey } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

import type { InferResponseType } from "hono/client";

type AuditLogPage = InferResponseType<
  (typeof api.organizations)[":id"]["audit"]["log"]["$get"],
  200
>;
type AuditLogEntry = AuditLogPage["entries"][number];

interface AuditLogProps {
  readonly organizationId: string;
  /** This page's path, for the links to older and newer events. */
  readonly path: string;
  readonly before?: string;
}

/** What happened in the workspace, who did it and when (#1076). */
export async function AuditLog({
  organizationId,
  path,
  before,
}: AuditLogProps) {
  const [{ t, i18n }, page] = await Promise.all([
    getTranslation({ ns: ["organization", "common"] }),
    loadPage(organizationId, before),
  ]);

  if (!page) {
    return (
      <EmptyState
        role="alert"
        icon={<Icons.TriangleAlert />}
        title={t("st.auditError.title")}
        description={t("st.auditError.description")}
      >
        <a href={path} className={buttonVariants({ variant: "outline" })}>
          {t("st.auditError.retry")}
        </a>
      </EmptyState>
    );
  }

  const labelOf = (action: string) => {
    const keys = [`st.audit.${action}`, `st.auditArea.${action.split(".")[0]}`];
    for (const key of keys) {
      if (isKey(key, i18n, "organization")) return t(key);
    }
    return t("st.auditArea.other");
  };

  const eventOf = ({ action, member, role }: AuditLogEntry) => {
    const details = [member, role && t(`common:${role}`)].filter(Boolean);
    const event = labelOf(action);
    return details.length
      ? t("st.auditTeamChange", { event, details: details.join(" · ") })
      : event;
  };

  const actorOf = ({ actor }: AuditLogEntry) => {
    if (actor.kind === "staff") {
      return actor.onBehalfOf
        ? t("st.actorStaffFor", { name: actor.onBehalfOf })
        : t("st.actorStaff");
    }
    if (actor.kind === "system") return t("st.actorSystem");
    return actor.name ?? t("st.actorGone");
  };

  const time = new Intl.DateTimeFormat(gregorianLocale(i18n.language), {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: page.timeZone,
  });

  return (
    <div className="flex w-full min-w-0 flex-col gap-4" data-testid="audit-log">
      {page.entries.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("st.colEvent")}</TableHead>
              <TableHead>{t("st.colActor")}</TableHead>
              <TableHead>{t("st.colTime")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.entries.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="min-w-40 whitespace-normal">
                  <bdi>{eventOf(entry)}</bdi>
                </TableCell>
                <TableCell className="whitespace-normal">
                  <bdi>{actorOf(entry)}</bdi>
                </TableCell>
                <TableCell className="text-muted-foreground whitespace-normal tabular-nums">
                  <time dateTime={entry.createdAt}>
                    {time.format(new Date(entry.createdAt))}
                  </time>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <EmptyState icon={<Icons.FileText />} title={t("st.emptyAudit")} />
      )}
      {(before || page.nextBefore) && (
        <nav className="flex flex-wrap gap-2" aria-label={t("common:auditLog")}>
          {before && (
            <TurboLink
              href={path}
              className={buttonVariants({ variant: "outline" })}
            >
              {t("st.auditNewest")}
            </TurboLink>
          )}
          {page.nextBefore && (
            <TurboLink
              href={`${path}?before=${page.nextBefore}`}
              className={buttonVariants({ variant: "outline" })}
            >
              {t("st.auditOlder")}
            </TurboLink>
          )}
        </nav>
      )}
    </div>
  );
}

/** Null when the API could not answer. */
const loadPage = async (
  id: string,
  before: string | undefined,
): Promise<AuditLogPage | null> => {
  const response = await api.organizations[":id"].audit.log.$get({
    param: { id },
    query: { before },
  });
  return response.ok ? await response.json() : null;
};
