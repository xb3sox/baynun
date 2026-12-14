"use client";

import { useEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import { actionsFor, contactLabel, threadActionLayout } from "../lib/state";
import { CONTACT_PANEL_ID } from "./contact-panel";
import { ChannelIcon, HandlingBadge } from "./conversation-meta";
import { MacroMenu } from "./macro-menu";
import { ThreadPresence } from "./presence-indicator";
import { SlaBadge } from "./sla-badge";
import { ThreadLabels } from "./thread-labels";
import { ThreadRating } from "./thread-rating";

import type { HandoffAction } from "../lib/api";
import type { ThreadAction } from "../lib/state";
import type { ConversationProcedure, ConversationSummary } from "../lib/types";

/** `focusableWhenDisabled` keeps focus on a button that just became inert, but
 * the base button only styles the native `disabled` attribute. */
const disabledStyle =
  "data-disabled:pointer-events-none data-disabled:opacity-50";

export function ThreadHeader({
  organizationId,
  canManage,
  conversation,
  currentUserId,
  backHref,
  busy,
  titleRef,
  panelOpen,
  onTogglePanel,
  onOpenSheet,
  onAction,
  onAssignMe,
  procedure,
}: {
  organizationId: string;
  canManage: boolean;
  /** Whether the inline contact panel (wide screens) is open. */
  panelOpen: boolean;
  onTogglePanel: () => void;
  onOpenSheet: () => void;
  conversation: ConversationSummary;
  currentUserId: string | undefined;
  backHref: string;
  busy: boolean;
  titleRef: React.Ref<HTMLHeadingElement>;
  onAction: (action: HandoffAction) => void;
  onAssignMe: () => void;
  /** The procedure the AI follows here, if any (issue #476). */
  procedure?: ConversationProcedure | null;
}) {
  const { t } = useTranslation("dashboard");
  const actions = actionsFor(conversation.status, conversation.channel);
  const name = contactLabel(conversation, t("inbox.guest"));
  const assignedToMe =
    !!currentUserId && conversation.assignee?.id === currentUserId;
  const assignee = conversation.assignee?.id
    ? t("inbox.assignedTo", {
        name: conversation.assignee.name ?? conversation.assignee.email,
      })
    : t("inbox.unassigned");

  const layout = threadActionLayout(actions, assignedToMe);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  // After an action, the focused button may be removed once the new state
  // lands (Resolve -> Reopen). Send focus to the new primary instead of
  // letting it drop to <body>. Runs after every render: the removal can land
  // in any later render, not only when `busy` flips.
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (busy || !restoreFocus.current) return;
    const active = document.activeElement;
    if (active && active !== document.body) {
      // Focus moved somewhere else on purpose: stop tracking.
      if (!groupRef.current?.contains(active)) restoreFocus.current = false;
      return;
    }
    restoreFocus.current = false;
    primaryRef.current?.focus();
  });
  const runAction = (run: () => void) => {
    restoreFocus.current = true;
    run();
  };
  const actionItems: Record<
    ThreadAction,
    { label: string; icon: React.ReactNode; run: () => void }
  > = {
    takeover: {
      label: t("inbox.actions.takeover"),
      icon: <Icons.Headset aria-hidden />,
      run: () => runAction(() => onAction("takeover")),
    },
    "resume-ai": {
      label: t("inbox.actions.resumeAi"),
      icon: <Icons.Bot aria-hidden />,
      run: () => runAction(() => onAction("resume-ai")),
    },
    resolve: {
      label: t("inbox.actions.resolve"),
      icon: <Icons.CircleCheck aria-hidden />,
      run: () => runAction(() => onAction("resolve")),
    },
    reopen: {
      label: t("inbox.actions.reopen"),
      icon: <Icons.Undo2 aria-hidden />,
      run: () => runAction(() => onAction("reopen")),
    },
    "assign-me": {
      label: t("inbox.actions.assignMe"),
      icon: <Icons.UserCheck aria-hidden />,
      run: () => runAction(onAssignMe),
    },
  };

  return (
    <header className="flex flex-col gap-3 border-b p-3">
      <div className="flex items-center gap-2">
        <Link
          href={backHref}
          aria-label={t("inbox.back")}
          className={
            buttonVariants({ variant: "ghost", size: "icon-sm" }) + " lg:hidden"
          }
        >
          <Icons.ArrowLeft aria-hidden className="rtl:-scale-x-100" />
        </Link>
        <div className="flex min-w-0 flex-1 flex-col">
          <h2
            ref={titleRef}
            tabIndex={-1}
            dir="auto"
            className="font-heading truncate text-lg leading-normal font-bold outline-none"
          >
            {name}
          </h2>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <ChannelIcon channel={conversation.channel} />
            <span dir="auto">{conversation.agentName}</span>
            <span aria-hidden>·</span>
            <span dir="auto">{assignee}</span>
            <HandlingBadge status={conversation.status} />
            <SlaBadge sla={conversation.sla} detailed />
            {procedure ? <ProcedureBadge procedure={procedure} /> : null}
          </div>
          <ThreadPresence conversationId={conversation.id} />
        </div>
        <MacroMenu
          organizationId={organizationId}
          conversationId={conversation.id}
        />
        {/* Wide screens toggle the inline panel; narrower ones open a sheet. */}
        <Button
          variant="ghost"
          size="icon-sm"
          className="2xl:hidden"
          aria-label={t("inbox.contact.toggle")}
          aria-haspopup="dialog"
          onClick={onOpenSheet}
        >
          <Icons.UserRound aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="max-2xl:hidden"
          aria-label={t("inbox.contact.toggle")}
          aria-expanded={panelOpen}
          aria-controls={CONTACT_PANEL_ID}
          onClick={onTogglePanel}
        >
          <Icons.PanelRight aria-hidden className="rtl:-scale-x-100" />
        </Button>
      </div>
      <ThreadLabels
        organizationId={organizationId}
        conversation={conversation}
        canManage={canManage}
      />
      <ThreadRating
        organizationId={organizationId}
        conversation={conversation}
        canManage={canManage}
      />
      {/* Thread actions (#288): one primary and at most two more inline
          (only those that apply), the rest in an overflow menu. Below `sm`
          only the primary stays inline so the row never wraps at 390. */}
      {layout.primary ? (
        <div
          ref={groupRef}
          role="group"
          aria-label={t("inbox.actionsLabel")}
          className="flex items-center gap-2"
        >
          <Button
            ref={primaryRef}
            size="sm"
            focusableWhenDisabled
            className={disabledStyle}
            disabled={busy}
            onClick={actionItems[layout.primary].run}
          >
            {actionItems[layout.primary].icon}
            {actionItems[layout.primary].label}
          </Button>
          {layout.visible.map((key) => (
            <Button
              key={key}
              size="sm"
              variant="outline"
              focusableWhenDisabled
              className={cn(disabledStyle, "max-sm:hidden")}
              disabled={busy}
              onClick={actionItems[key].run}
            >
              {actionItems[key].icon}
              {actionItems[key].label}
            </Button>
          ))}
          {layout.visible.length + layout.overflow.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("inbox.actions.more")}
                    className={cn(layout.overflow.length === 0 && "sm:hidden")}
                  >
                    <Icons.Ellipsis aria-hidden className="size-4" />
                  </Button>
                }
              />
              <DropdownMenuContent align="start" className="w-44">
                {layout.visible.map((key) => (
                  <DropdownMenuItem
                    key={key}
                    className="sm:hidden"
                    disabled={busy}
                    onClick={actionItems[key].run}
                  >
                    {actionItems[key].icon}
                    {actionItems[key].label}
                  </DropdownMenuItem>
                ))}
                {layout.overflow.map((key) => (
                  <DropdownMenuItem
                    key={key}
                    disabled={busy}
                    onClick={actionItems[key].run}
                  >
                    {actionItems[key].icon}
                    {actionItems[key].label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      ) : null}
      {conversation.channel === "chatwoot" ? (
        <p className="text-muted-foreground text-xs">
          {t("inbox.chatwootHint")}
        </p>
      ) : conversation.status === "escalated" ? (
        <p className="text-muted-foreground text-xs">
          {t("inbox.externalHint")}
        </p>
      ) : null}
    </header>
  );
}

/** Which procedure the AI follows and its current step. */
function ProcedureBadge({ procedure }: { procedure: ConversationProcedure }) {
  const { t } = useTranslation("dashboard");
  return (
    <Badge variant="outline">
      <Icons.CheckSquare aria-hidden className="size-3" />
      <span className="sr-only">{t("inbox.procedure.label")}: </span>
      {procedure.status === "completed"
        ? t("inbox.procedure.completed", { name: procedure.name })
        : t("inbox.procedure.active", {
            name: procedure.name,
            step: procedure.step,
            count: procedure.stepCount,
          })}
    </Badge>
  );
}
