"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { authClient } from "~/lib/auth/client";
import { admin } from "~/modules/admin/lib/api";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDate, isolate } from "~/modules/common/records/format";
import { deviceName } from "~/modules/user/settings/security/device-name";

import { errorMessage } from "../../table/error-message";
import { ListCard, ListRow } from "../../table/list-card";

/** Rows shown at first, and how many each "Show more" adds. */
const SHOWN = 5;
const STEP = 20;

interface SessionsListProps {
  readonly id: string;
}

interface Ending {
  /** Null ends every session. */
  token: string | null;
  device: string;
}

export const SessionsList = ({ id }: SessionsListProps) => {
  const { t, i18n } = useTranslation(["common", "admin", "auth"]);
  const queryClient = useQueryClient();
  const current = authClient.useSession().data?.session.id;
  const { data: user } = useQuery(admin.queries.users.get({ id }));
  const sessionsQuery = admin.queries.users.getSessions({ id });
  const query = useQuery(sessionsQuery);
  const [ending, setEnding] = useState<Ending | null>(null);
  const [limit, setLimit] = useState(SHOWN);

  const done = async (title: string) => {
    await queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey });
    toast.add({ title, type: "success" });
    setEnding(null);
  };
  const revoke = useMutation({
    ...admin.mutations.users.sessions.revoke,
    onError: () => undefined,
    onSuccess: () => done(t("auth:account.sessions.revoke.success")),
  });
  const revokeAll = useMutation({
    ...admin.mutations.users.sessions.revokeAll,
    onError: () => undefined,
    onSuccess: () => done(t("admin:users.user.sessions.revokeAll.success")),
  });

  // This device first, then the most recently used.
  const sessions = (query.data?.sessions ?? []).toSorted(
    (a, b) =>
      Number(b.id === current) - Number(a.id === current) ||
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  const name = isolate(user?.name ?? "");
  const isAll = ending !== null && ending.token === null;
  const failure = errorMessage(
    revoke.error ?? revokeAll.error,
    t("common:error.general"),
  );

  return (
    <>
      <ListCard
        id="user-sessions"
        title={
          sessions.length > SHOWN
            ? `${t("common:sessions")} (${sessions.length})`
            : t("common:sessions")
        }
        query={query}
        isEmpty={sessions.length === 0}
        emptyText={t("auth:account.sessions.noSessions")}
        name={t("common:sessions")}
        action={
          sessions.length > 0 ? (
            <Button
              variant="outline"
              onClick={() => setEnding({ token: null, device: "" })}
            >
              {t("admin:users.user.sessions.endAll.cta")}
            </Button>
          ) : null
        }
      >
        {sessions.slice(0, limit).map((session) => {
          const device = deviceName(session.userAgent);
          const label =
            device.browser && device.system
              ? t("auth:account.sessions.device", {
                  browser: device.browser,
                  system: device.system,
                })
              : (device.browser ??
                device.system ??
                t("auth:account.sessions.unknown"));

          return (
            <ListRow
              key={session.id}
              icon={<Icons.MonitorSmartphone className="size-4" />}
              title={
                <>
                  <span title={session.userAgent ?? undefined}>{label}</span>
                  {session.id === current && (
                    <Badge variant="outline">
                      {t("admin:users.user.sessions.thisDevice")}
                    </Badge>
                  )}
                </>
              }
              meta={[
                session.ipAddress ? (
                  <bdi key="ip" dir="ltr">
                    {session.ipAddress}
                  </bdi>
                ) : null,
                t("admin:users.user.sessions.lastActive", {
                  date: formatDate(session.updatedAt, i18n.language),
                }),
              ]}
              action={
                <Button
                  variant="ghost"
                  aria-label={t("admin:users.user.sessions.endLabel", {
                    device: label,
                  })}
                  onClick={() =>
                    setEnding({ token: session.token, device: label })
                  }
                >
                  {t("admin:users.user.sessions.end")}
                </Button>
              }
            />
          );
        })}
      </ListCard>
      {sessions.length > limit ? (
        <Button
          variant="outline"
          className="self-start"
          onClick={() => setLimit(limit + STEP)}
        >
          {t("auth:account.sessions.showMore")}
        </Button>
      ) : null}

      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(open) => {
          if (open) return;
          revoke.reset();
          revokeAll.reset();
          setEnding(null);
        }}
        destructive
        keepOpen
        pending={revoke.isPending || revokeAll.isPending}
        error={failure}
        title={
          isAll
            ? t("admin:users.user.sessions.endAll.title")
            : t("admin:users.user.sessions.endOne.title")
        }
        description={
          isAll
            ? t("admin:users.user.sessions.endAll.description", { name })
            : t("admin:users.user.sessions.endOne.description", {
                name,
                device: isolate(ending?.device ?? ""),
              })
        }
        confirmLabel={
          isAll
            ? t("admin:users.user.sessions.endAll.cta")
            : t("admin:users.user.sessions.endOne.action")
        }
        onConfirm={() => {
          if (!ending) return;
          if (ending.token === null) revokeAll.mutate({ userId: id });
          else revoke.mutate({ sessionToken: ending.token });
        }}
      />
    </>
  );
};
