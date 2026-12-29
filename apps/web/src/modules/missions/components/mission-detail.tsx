"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Label } from "@workspace/ui-web/label";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { missions } from "../lib/api";
import { useMissionErrorText } from "../lib/use-mission-error";

import type { Mission, MissionContact } from "../lib/api";
import type { MissionContactStatus } from "../lib/missions";

/** The API keeps text drafts to this length (`MAX_DRAFT_CHARS`). */
const MAX_DRAFT_CHARS = 1000;

const CONTACT_VARIANT = {
  active: "secondary",
  awaiting_approval: "secondary",
  goal_reached: "success",
  declined: "outline",
  opted_out: "outline",
  limit_reached: "outline",
  stopped: "outline",
  skipped: "outline",
} as const satisfies Record<MissionContactStatus, string>;

/** One mission opened: drafts waiting for approval, then every contact. */
export function MissionDetail({
  organizationId,
  organizationSlug,
  mission,
}: {
  organizationId: string;
  organizationSlug: string;
  mission: Mission;
}) {
  return (
    <div className="flex flex-col gap-4 border-t pt-4">
      {mission.status === "running" ? (
        <ApprovalQueue organizationId={organizationId} missionId={mission.id} />
      ) : null}
      <ContactsTable
        organizationId={organizationId}
        organizationSlug={organizationSlug}
        missionId={mission.id}
      />
    </div>
  );
}

function ApprovalQueue({
  organizationId,
  missionId,
}: {
  organizationId: string;
  missionId: string;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(
    missions.queries.contacts(organizationId, missionId, "awaiting_approval"),
  );
  const drafts = query.data ?? [];

  return (
    <section
      aria-label={t("missions.queue.title")}
      className="flex flex-col gap-2"
    >
      <h3 className="text-sm font-semibold">{t("missions.queue.title")}</h3>
      {query.isPending ? (
        <Skeleton className="h-16 w-full" aria-hidden="true" />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("missions.queue.loadError")}
          retryLabel={t("records.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : drafts.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("missions.queue.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {drafts.map((draft) => (
            <DraftItem
              key={draft.id}
              organizationId={organizationId}
              missionId={missionId}
              draft={draft}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function DraftItem({
  organizationId,
  missionId,
  draft,
}: {
  organizationId: string;
  missionId: string;
  draft: MissionContact;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useMissionErrorText();
  const ids = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(draft.draftText ?? "");
  const refresh = () =>
    void queryClient.invalidateQueries({
      queryKey: missions.queries.all(organizationId),
    });
  const onError = (error: unknown) =>
    toast.add({ title: errorText(error), type: "error" });
  const approve = useMutation({
    ...missions.mutations.approve,
    onSettled: refresh,
  });
  const reject = useMutation({
    ...missions.mutations.reject,
    onSettled: refresh,
  });
  const target = { organizationId, missionId, missionContactId: draft.id };
  const pending = approve.isPending || reject.isPending;
  const canEdit = draft.draftKind === "text";
  const trimmed = text.trim();

  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span dir="auto" className="font-medium">
          {draft.contactName}
        </span>
        <Badge variant="outline">
          {t(
            draft.draftKind === "template"
              ? "missions.queue.kindTemplate"
              : "missions.queue.kindText",
          )}
        </Badge>
      </div>
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-text`}>{t("missions.queue.editLabel")}</Label>
          <Textarea
            id={`${ids}-text`}
            dir="auto"
            value={text}
            maxLength={MAX_DRAFT_CHARS}
            rows={4}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
      ) : draft.draftText ? (
        <p
          dir="auto"
          className="bg-muted rounded-md p-2 text-sm whitespace-pre-wrap"
        >
          {draft.draftText}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {editing ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => {
                setEditing(false);
                setText(draft.draftText ?? "");
              }}
            >
              {t("records.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={pending || !trimmed}
              onClick={() =>
                approve.mutate(
                  { ...target, text: trimmed },
                  {
                    onSuccess: () =>
                      toast.add({
                        title: t("missions.queue.approved"),
                        type: "success",
                      }),
                    onError,
                  },
                )
              }
            >
              {approve.isPending ? <Spinner /> : null}
              {t("missions.queue.approveEdited")}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() =>
                reject.mutate(target, {
                  onSuccess: () =>
                    toast.add({
                      title: t("missions.queue.rejected"),
                      type: "success",
                    }),
                  onError,
                })
              }
            >
              {reject.isPending ? <Spinner /> : null}
              {t("missions.queue.reject")}
            </Button>
            {canEdit ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => setEditing(true)}
              >
                {t("missions.queue.edit")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={() =>
                approve.mutate(target, {
                  onSuccess: () =>
                    toast.add({
                      title: t("missions.queue.approved"),
                      type: "success",
                    }),
                  onError,
                })
              }
            >
              {approve.isPending ? <Spinner /> : null}
              {t("missions.queue.approve")}
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

function ContactsTable({
  organizationId,
  organizationSlug,
  missionId,
}: {
  organizationId: string;
  organizationSlug: string;
  missionId: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const query = useQuery(missions.queries.contacts(organizationId, missionId));
  const rows = query.data ?? [];
  const count = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });
  const paths = pathsConfig.dashboard.organization(organizationSlug);

  return (
    <section
      aria-label={t("missions.contacts.title")}
      className="flex flex-col gap-2"
    >
      <h3 className="text-sm font-semibold">{t("missions.contacts.title")}</h3>
      {query.isPending ? (
        <Skeleton className="h-24 w-full" aria-hidden="true" />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("missions.contacts.loadError")}
          retryLabel={t("records.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("missions.contacts.empty")}
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("missions.contacts.contact")}</TableHead>
              <TableHead>{t("missions.contacts.status")}</TableHead>
              <TableHead>{t("missions.contacts.attempts")}</TableHead>
              <TableHead>{t("missions.contacts.outcome")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("missions.contacts.thread")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <span dir="auto">{row.contactName}</span>
                </TableCell>
                <TableCell>
                  <Badge variant={CONTACT_VARIANT[row.status]}>
                    {t(`missions.contactStatus.${row.status}`)}
                  </Badge>
                  {row.statusReason === "judge_failed" ? (
                    <p className="text-muted-foreground mt-1 text-xs whitespace-normal">
                      {t("missions.contacts.judgeFailed")}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell className="tabular-nums">
                  {count.format(row.attempts)}
                </TableCell>
                <TableCell>
                  {row.conversationOutcome
                    ? t(`missions.outcome.${row.conversationOutcome}`)
                    : t("missions.outcome.none")}
                </TableCell>
                <TableCell className="text-end">
                  {row.conversationId ? (
                    <Link
                      href={paths.inbox.conversation(row.conversationId)}
                      className="text-primary text-sm underline-offset-4 hover:underline"
                    >
                      {t("missions.contacts.openThread")}
                      <span className="sr-only"> {row.contactName}</span>
                    </Link>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
