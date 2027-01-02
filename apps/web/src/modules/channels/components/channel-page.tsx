"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

import { channelId } from "../lib/channel-route";

import type { ChannelKey } from "../lib/channel-route";
import type { ItemState } from "../lib/channel-status";
import type { StatusDotTone } from "@workspace/ui-web/status-dot";

export const CHANNEL_ICONS = {
  website: Icons.Globe2,
  whatsapp: Icons.MessageCircle,
  email: Icons.Mail,
  telegram: Icons.Send,
  voice: Icons.Phone,
  metaPages: Icons.MessagesSquare,
  chatwoot: Icons.Inbox,
  helpdesk: Icons.LifeBuoy,
} satisfies Record<ChannelKey, unknown>;

export const STATE_TONES = {
  attention: "danger",
  waiting: "warning",
  connected: "success",
  paused: "neutral",
} as const satisfies Record<ItemState, StatusDotTone>;

interface Gate {
  roleKnown: boolean;
  canManage: boolean;
  /** Who may, for someone who may not. */
  restricted: string;
}

/**
 * One channel on its own page: the way back, its name, its one button and
 * what is connected to it. Opening it moves focus to it.
 */
export function ChannelPage({
  channel,
  action,
  gate,
  secretOpen = false,
  children,
}: {
  channel: ChannelKey;
  action?: React.ReactNode;
  gate?: Gate;
  /** A value shown only once is on screen: going back asks first. */
  secretOpen?: boolean;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const root = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const Icon = CHANNEL_ICONS[channel];

  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <div
      ref={root}
      id={channelId(channel)}
      tabIndex={-1}
      className="flex w-full max-w-180 min-w-0 flex-col gap-6 outline-none"
    >
      <div className="flex flex-col gap-3">
        <a
          href="#channels"
          onClick={(event) => {
            if (!secretOpen) return;
            event.preventDefault();
            setLeaving(true);
          }}
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "text-muted-foreground -ms-3 self-start",
          )}
        >
          <Icons.ChevronLeft aria-hidden className="rtl:-scale-x-100" />
          {t("channels.title")}
        </a>
        <PageHeader
          // In the title, not before it: the header's button then stands level
          // with one line, not with an avatar.
          title={
            <span className="flex items-center gap-3">
              <Icon
                aria-hidden
                className="text-muted-foreground size-5 shrink-0"
              />
              {t(`channels.${channel}.title`)}
            </span>
          }
          actions={gate && !gate.canManage ? null : action}
        />
      </div>
      {gate && !gate.roleKnown ? (
        <RowsSkeleton />
      ) : gate && !gate.canManage ? (
        <p className="text-muted-foreground text-sm">{gate.restricted}</p>
      ) : (
        children
      )}
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={t("common:ui.leaveTitle")}
        description={t("common:ui.leaveDescription")}
        confirmLabel={t("common:ui.leave")}
        cancelLabel={t("common:ui.keepEditing")}
        destructive
        onConfirm={() => {
          window.location.hash = "channels";
        }}
      />
    </div>
  );
}

export function RowsSkeleton({
  rows = 2,
  className = "h-14",
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className="bg-card divide-y rounded-xl border max-md:-mx-4 max-md:rounded-none max-md:border-x-0 sm:max-md:-mx-6"
    >
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className={cn("flex items-center gap-4 px-4", className)}
        >
          <Skeleton className="h-4 w-40" />
          <Skeleton className="ms-auto h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

/** A connect form stands in its own card on the page, bare in a sheet. */
export const formClass = (inSheet: boolean) =>
  cn(
    "flex flex-col",
    inSheet ? "gap-5" : "bg-card gap-4 rounded-xl border p-4 sm:p-5",
  );

/** Two fields side by side on the page, under each other in a sheet. */
export const fieldsClass = (inSheet: boolean) =>
  cn("grid", inSheet ? "gap-5" : "gap-4 sm:grid-cols-2");

/** The same form, once something is already connected. */
export function AddSheet({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent size="md">
        <SheetHeader>
          <SheetTitle className="text-lg font-semibold">{title}</SheetTitle>
        </SheetHeader>
        <SheetBody className="gap-6 pb-4">{children}</SheetBody>
      </SheetContent>
    </Sheet>
  );
}
