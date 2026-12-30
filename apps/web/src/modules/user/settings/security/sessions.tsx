"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Count } from "@workspace/ui-web/count";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { auth } from "~/modules/auth/lib/api";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { formatDateTime, formatDay } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { user } from "~/modules/user/lib/api";

import { deviceName } from "./device-name";
import { RowsSkeleton } from "./rows-skeleton";

/** Rows shown at first: enough to spot a stranger. */
const SHOWN = 5;
/** Rows each "Show more" adds. */
const STEP = 20;

interface Session {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Where the person is signed in: this device first, then the newest. */
export const Sessions = () => {
  const { t } = useTranslation(["common", "auth"]);
  const current = authClient.useSession();
  const currentId = current.data?.session.id;
  // Support staff looking at an account do not sign its owner out.
  const isImpersonated = !!current.data?.session.impersonatedBy;
  const router = useLocaleRouter();
  const [limit, setLimit] = useState(SHOWN);
  const listRef = useRef<HTMLUListElement>(null);

  const query = useQuery({
    ...user.queries.sessions.getAll(current.data?.user.id),
    enabled: !!current.data?.user.id,
  });

  const signOut = useMutation({
    ...auth.mutations.signOut,
    onSuccess: () => router.replace(pathsConfig.index),
  });
  const revoke = useMutation({
    ...user.mutations.sessions.revoke,
    onSuccess: async (_, id) => {
      toast.add({
        title: t("account.sessions.revoke.success"),
        type: "success",
      });
      if (id === currentId) {
        await signOut.mutateAsync(undefined);
        return;
      }
      await query.refetch();
    },
  });

  const all = query.data ?? [];
  const sessions = [
    ...all.filter(({ id }) => id === currentId),
    ...all.filter(({ id }) => id !== currentId),
  ];
  const shown = sessions.slice(0, limit);

  const showMore = () => {
    const firstNew = shown.length;
    flushSync(() => setLimit(limit + STEP));
    // The button moves down or goes: carry on from the first new row.
    listRef.current?.children
      .item(firstNew)
      ?.querySelector("button")
      ?.focus({ preventScroll: true });
  };

  return (
    <SettingsCard>
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between sm:gap-6">
        <SettingsCardHeader>
          <SettingsCardTitle>
            {t("account.sessions.title")}
            {sessions.length > SHOWN ? (
              <>
                {" "}
                <Count tone="plain" className="ms-1 text-sm font-normal">
                  {sessions.length}
                </Count>
              </>
            ) : null}
          </SettingsCardTitle>
          <SettingsCardDescription>
            {t("account.sessions.description")}
          </SettingsCardDescription>
        </SettingsCardHeader>
        {sessions.length > 1 && !isImpersonated ? (
          <SignOutOthers onDone={() => query.refetch()} />
        ) : null}
      </div>

      <SettingsCardContent>
        {current.isPending || query.isPending ? (
          <RowsSkeleton rows={3} />
        ) : query.isError && !query.data ? (
          <LoadErrorRow
            title={t("account.sessions.error")}
            retryLabel={t("tryAgain")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <>
            <ul ref={listRef} className="divide-border flex flex-col divide-y">
              {shown.map((session) => (
                <Device
                  key={session.id}
                  session={session}
                  isCurrent={session.id === currentId}
                  isPending={
                    (revoke.isPending && revoke.variables === session.id) ||
                    (signOut.isPending && session.id === currentId)
                  }
                  onSignOut={() => revoke.mutate(session.id)}
                />
              ))}
            </ul>
            {sessions.length > shown.length ? (
              <Button
                type="button"
                variant="outline"
                className="mt-3"
                onClick={showMore}
              >
                {t("account.sessions.showMore")}
              </Button>
            ) : null}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};

function Device({
  session,
  isCurrent,
  isPending,
  onSignOut,
}: {
  session: Session;
  isCurrent: boolean;
  isPending: boolean;
  onSignOut: () => void;
}) {
  const { t, i18n } = useTranslation(["common", "auth"]);
  const { browser, system } = deviceName(session.userAgent);
  const name =
    browser && system
      ? t("account.sessions.device", { browser, system })
      : (browser ?? system ?? t("account.sessions.unknown"));
  const locale = i18n.language;
  const signedInOn = formatDay(session.createdAt, locale);
  // A session notes its use at most once a day, so this one is only a day.
  const lastActiveOn = formatDay(session.updatedAt, locale);

  const button = (
    <Button
      type="button"
      variant="ghost"
      className="text-muted-foreground group-hover/device:text-foreground hover:text-foreground focus-visible:text-foreground -me-3"
      disabled={isPending}
      aria-label={t("account.sessions.revoke.label", { device: name })}
      {...(!isCurrent && { onClick: onSignOut })}
    >
      {isPending ? <Spinner /> : null}
      {t("account.sessions.revoke.cta")}
    </Button>
  );

  return (
    <li
      data-current={isCurrent || undefined}
      className="group/device flex min-h-14 min-w-0 items-center gap-3 py-2.5"
    >
      <Icons.MonitorSmartphone
        aria-hidden
        className="text-muted-foreground size-4 shrink-0"
      />
      <div
        className="min-w-0 flex-1 text-sm"
        // The browser's own words, for the rare case they are needed.
        title={[formatDateTime(session.createdAt, locale), session.userAgent]
          .filter(Boolean)
          .join("\n")}
      >
        <p className="flex min-w-0 flex-wrap items-center gap-x-3">
          <span className="min-w-0 truncate font-medium">{name}</span>
          {isCurrent ? (
            <StatusDot tone="success" className="text-[0.8125rem]">
              {t("account.sessions.thisDevice")}
            </StatusDot>
          ) : null}
        </p>
        <p className="text-muted-foreground flex min-w-0 flex-wrap gap-x-3">
          <span>
            {t("account.sessions.signedIn", {
              date: formatRelativeTime(session.createdAt, locale),
            })}
          </span>
          {isCurrent || lastActiveOn === signedInOn ? null : (
            <span>
              {t("account.sessions.lastActive", { date: lastActiveOn })}
            </span>
          )}
          {session.ipAddress ? (
            <bdi dir="ltr" className="min-w-0 truncate">
              {session.ipAddress}
            </bdi>
          ) : null}
        </p>
      </div>
      {isCurrent ? (
        <ConfirmDialog
          trigger={button}
          title={t("account.sessions.revoke.cta")}
          description={t("account.sessions.currentConfirm")}
          confirmLabel={t("account.sessions.revoke.cta")}
          onConfirm={onSignOut}
        />
      ) : (
        button
      )}
    </li>
  );
}

function SignOutOthers({ onDone }: { onDone: () => Promise<unknown> }) {
  const { t } = useTranslation(["common", "auth"]);
  const [isOpen, setIsOpen] = useState(false);
  const revokeOthers = useMutation({
    ...user.mutations.sessions.revokeOthers,
    onSuccess: async () => {
      await onDone();
      setIsOpen(false);
      toast.add({
        title: t("account.sessions.revoke.success"),
        type: "success",
      });
    },
    // The dialog says it.
    onError: () => undefined,
  });

  return (
    <ConfirmDialog
      trigger={
        <Button type="button" variant="outline">
          {t("account.sessions.revokeOthers.cta")}
        </Button>
      }
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (open) revokeOthers.reset();
      }}
      title={t("account.sessions.revokeOthers.cta")}
      description={t("account.sessions.revokeOthers.confirm")}
      confirmLabel={t("account.sessions.revokeOthers.cta")}
      keepOpen
      pending={revokeOthers.isPending}
      error={revokeOthers.isError ? t("account.actionError") : null}
      onConfirm={() => revokeOthers.mutate()}
    />
  );
}
