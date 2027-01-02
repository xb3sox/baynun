"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { inbox, InboxApiError } from "~/modules/inbox/lib/api";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { errorKeyFor, failureReasonKey } from "~/modules/inbox/lib/state";

import { channels } from "../lib/api";
import { stuckSendAction, stuckStateKey } from "../lib/state";

import type { Connection, StuckSend } from "../lib/api";

/**
 * WhatsApp messages that did not go out (failed, unconfirmed, or still
 * waiting), with a replay through the inbox retry endpoint where it is safe.
 */
export function StuckSendsPanel({
  organizationId,
  organizationSlug,
  connections,
}: {
  organizationId: string;
  organizationSlug: string;
  connections: Connection[];
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(channels.queries.stuckSends(organizationId));
  const sends = query.data?.sends ?? [];
  const routes = pathsConfig.dashboard.organization(organizationSlug);
  const numberOf = (connectionId: string | null) => {
    const conn = connections.find((c) => c.id === connectionId);
    return conn ? (conn.displayPhoneNumber ?? conn.phoneNumberId) : null;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("channels.stuck.title")}</CardTitle>
        <CardDescription>{t("channels.stuck.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <div className="flex flex-col gap-2" aria-hidden="true">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : query.isError && !query.data ? (
          <LoadErrorRow
            title={t("channels.stuck.loadError")}
            retryLabel={t("channels.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : sends.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.stuck.empty")}
          </p>
        ) : (
          <ul
            aria-label={t("channels.stuck.listLabel")}
            className="flex flex-col gap-2"
          >
            {sends.map((send) => (
              <StuckSendRow
                key={send.messageId}
                organizationId={organizationId}
                send={send}
                businessNumber={numberOf(send.connectionId)}
                conversationHref={routes.inbox.conversation(
                  send.conversationId,
                )}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function StuckSendRow({
  organizationId,
  send,
  businessNumber,
  conversationHref,
}: {
  organizationId: string;
  send: StuckSend;
  businessNumber: string | null;
  conversationHref: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: channels.queries.stuckSends(organizationId).queryKey,
    });
  const retry = useMutation({
    ...inbox.mutations.retry,
    onSuccess: async () => {
      toast.add({ title: t("inbox.failure.retried"), type: "success" });
      await refresh();
    },
    onError: (error) => {
      const key = errorKeyFor(
        error instanceof InboxApiError
          ? { status: error.status, code: error.code }
          : {},
      );
      toast.add({ title: t(`inbox.${key}`), type: "error" });
      void refresh();
    },
  });
  const action = stuckSendAction(send);
  const state = stuckStateKey(send.state);
  const failed = state === "failed" || state === "unconfirmed";
  const replay = (acceptDuplicateRisk: boolean) =>
    retry.mutate({
      organizationId,
      conversationId: send.conversationId,
      messageId: send.messageId,
      acceptDuplicateRisk,
    });
  const retryLabel = t("inbox.failure.retry");

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={failed ? "destructive" : "secondary"}>
            {t(`channels.stuck.state.${state}`)}
          </Badge>
          {send.contactPhone ? (
            <bdi dir="ltr" className="font-medium">
              {send.contactPhone}
            </bdi>
          ) : null}
          {businessNumber ? (
            <span className="text-muted-foreground">
              {t("channels.stuck.via")} <bdi dir="ltr">{businessNumber}</bdi>
            </span>
          ) : null}
          <span className="text-muted-foreground">
            {formatRelativeTime(send.createdAt, i18n.language)}
          </span>
        </div>
        <p dir="auto" className="line-clamp-2 text-sm break-words">
          {send.preview}
        </p>
        <p className="text-muted-foreground text-xs">
          {state === "failed" || state === "unconfirmed"
            ? t(`inbox.failure.reasons.${failureReasonKey(send.errorCode)}`)
            : t(`channels.stuck.hint.${state}`)}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Link
          href={conversationHref}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {t("channels.stuck.open")}
        </Link>
        {action === "retry" ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retry.isPending}
            onClick={() => replay(false)}
          >
            <Icons.RotateCcw aria-hidden className="rtl:-scale-x-100" />
            {retryLabel}
          </Button>
        ) : action === "confirm" ? (
          <ConfirmDialog
            trigger={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={retry.isPending}
              >
                <Icons.RotateCcw aria-hidden className="rtl:-scale-x-100" />
                {retryLabel}
              </Button>
            }
            title={t("inbox.failure.confirmTitle")}
            description={t("inbox.failure.confirmDescription")}
            confirmLabel={t("inbox.failure.confirmRetry")}
            pending={retry.isPending}
            onConfirm={() => replay(true)}
          />
        ) : null}
      </div>
    </li>
  );
}
