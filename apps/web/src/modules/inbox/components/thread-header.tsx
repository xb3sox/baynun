"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import { formatRelativeTime } from "../lib/format";
import { actionsFor, contactLabel, threadActionLayout } from "../lib/state";
import { useNow } from "../lib/use-now";
import { CONTACT_PANEL_ID } from "./contact-panel";
import { ChannelIcon, HandlingStatus } from "./conversation-meta";
import { HandBackDialog } from "./hand-back-dialog";
import { LabelChip } from "./label-chip";
import { MacroMenu } from "./macro-menu";
import { SlaBadge } from "./sla-badge";
import { LabelPicker } from "./thread-labels";
import { RatingItems, SaveCaseDialog } from "./thread-rating";

import type { HandoffAction } from "../lib/api";
import type { ThreadAction } from "../lib/state";
import type { ConversationDetail } from "../lib/types";

/** `focusableWhenDisabled` keeps focus on a button that just became inert, but
 * the base button only styles the native `disabled` attribute. */
const disabledStyle =
  "data-disabled:pointer-events-none data-disabled:opacity-50";

/** Label chips beside the name; the record column shows them all. */
const MAX_LABELS = 2;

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
  onReply,
}: {
  organizationId: string;
  canManage: boolean;
  /** Whether the inline record column (wide screens) is open. */
  panelOpen: boolean;
  onTogglePanel: () => void;
  onOpenSheet: () => void;
  conversation: ConversationDetail;
  currentUserId: string | undefined;
  backHref: string;
  busy: boolean;
  titleRef: React.Ref<HTMLHeadingElement>;
  onAction: (action: HandoffAction) => void;
  onAssignMe: () => void;
  /** Moves the focus to the reply box; false when no reply is possible. */
  onReply: () => boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const actions = actionsFor(conversation.status, conversation.channel);
  const name = contactLabel(conversation, t("inbox.guest"));
  const assignedToMe =
    !!currentUserId && conversation.assignee?.id === currentUserId;
  const assigneeName =
    conversation.assignee?.name ?? conversation.assignee?.email;
  const isHandledByMember =
    conversation.status === "human_handling" && !!conversation.assignee?.id;
  const assignee = conversation.assignee?.id
    ? t("inbox.assignedTo", { name: assigneeName })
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
  const [handingBack, setHandingBack] = useState(false);
  const giveBack = () => runAction(() => onAction("resume-ai"));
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
      // The agent would never answer an open message: ask first (#1254).
      run: conversation.lastMessageUnanswered
        ? () => setHandingBack(true)
        : giveBack,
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

  // A dialog, sheet or popover opened from the menu waits until the menu has
  // closed and given the focus back to its button, so it returns there too.
  const menuRef = useRef<HTMLButtonElement>(null);
  const afterMenu = useRef<(() => void) | null>(null);
  const runFromMenu = (key: ThreadAction) => {
    if (key === "resume-ai") afterMenu.current = actionItems[key].run;
    else actionItems[key].run();
  };
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [savingCase, setSavingCase] = useState(false);
  const now = useNow();
  const waitingTime = conversation.waitingSince ? (
    <time dateTime={conversation.waitingSince}>
      {formatRelativeTime(
        conversation.waitingSince,
        i18n.language,
        now,
        "narrow",
      )}
    </time>
  ) : null;

  return (
    <ThreadBar backHref={backHref}>
      {/* The name keeps some width; larger text moves the actions below it. */}
      <div className="flex min-w-0 flex-1 basis-20 flex-col">
        {/* On a phone the waiting time goes below the name when both do not fit (#1183). */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 lg:flex-nowrap">
          <h2
            ref={titleRef}
            tabIndex={-1}
            dir="auto"
            className="type-title max-w-max min-w-0 grow basis-25 truncate outline-none"
          >
            {name}
          </h2>
          {/* The record column lists and edits all labels. */}
          {conversation.labels.slice(0, MAX_LABELS).map((label) => (
            <LabelChip
              key={label.id}
              name={label.name}
              color={label.color}
              className="shrink-0 max-[90rem]:hidden"
            />
          ))}
          {/* Beside the name, so the waiting state has a line of its own. */}
          {waitingTime ? (
            <span className="text-warning shrink-0 text-xs font-semibold whitespace-nowrap min-[90rem]:hidden">
              {waitingTime}
            </span>
          ) : null}
        </div>
        <div className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs whitespace-nowrap">
          <HandlingStatus
            status={conversation.status}
            className={cn(
              "max-w-full shrink-0 text-xs",
              // The words need the room of the icon.
              conversation.waitingSince && "max-[90rem]:[&>svg]:hidden",
            )}
            detail={
              !waitingTime && isHandledByMember ? (
                <span dir="auto" className="truncate">
                  {assigneeName}
                </span>
              ) : null
            }
          >
            {waitingTime ? (
              <>
                <span className="max-[90rem]:hidden">
                  {t("inbox.waitingSentence")} · {waitingTime}
                </span>
                <span className="min-[90rem]:hidden">
                  {t("inbox.handling.waiting")}
                </span>
              </>
            ) : undefined}
          </HandlingStatus>
          {/* Also in the list row and the record column. */}
          <span className="flex min-w-0 items-center gap-2 max-2xl:hidden">
            {isHandledByMember ? null : (
              <span dir="auto" className="truncate">
                {assignee}
              </span>
            )}
            <ChannelIcon channel={conversation.channel} />
            <span dir="auto" className="truncate">
              {conversation.agentName}
            </span>
            <SlaBadge sla={conversation.sla} />
          </span>
        </div>
      </div>
      {/* One primary action and, where they fit, two more. Everything else is
          in the menu (#1058). */}
      <div
        ref={groupRef}
        role="group"
        aria-label={t("inbox.actionsLabel")}
        className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1 max-sm:gap-0 lg:gap-2"
      >
        {layout.primary ? (
          <Button
            ref={primaryRef}
            size="sm"
            focusableWhenDisabled
            // On a phone the waiting state needs the room.
            className={cn(disabledStyle, "max-sm:px-2.5")}
            disabled={busy}
            onClick={actionItems[layout.primary].run}
          >
            <span className="contents max-sm:hidden lg:max-2xl:hidden">
              {actionItems[layout.primary].icon}
            </span>
            {actionItems[layout.primary].label}
          </Button>
        ) : null}
        {/* From 1280 px one more action fits beside the waiting state, from
            1440 px two. */}
        {layout.visible.map((key, index) => (
          <Button
            key={key}
            size="sm"
            variant="outline"
            focusableWhenDisabled
            className={cn(
              disabledStyle,
              index === 0 ? "max-xl:hidden" : "max-[90rem]:hidden",
            )}
            disabled={busy}
            onClick={actionItems[key].run}
          >
            <span className="contents max-2xl:hidden">
              {actionItems[key].icon}
            </span>
            {actionItems[key].label}
          </Button>
        ))}
        {/* Wide screens toggle the record column; narrower ones open a sheet,
            from the menu on a phone. */}
        <Button
          variant="ghost"
          size="icon-sm"
          className="max-lg:hidden min-[90rem]:hidden"
          aria-label={t("inbox.contact.toggle")}
          aria-haspopup="dialog"
          onClick={onOpenSheet}
        >
          <Icons.UserRound aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="max-[90rem]:hidden"
          aria-label={t("inbox.contact.toggle")}
          aria-expanded={panelOpen}
          aria-controls={CONTACT_PANEL_ID}
          onClick={onTogglePanel}
        >
          <Icons.PanelRight aria-hidden className="rtl:-scale-x-100" />
        </Button>
        <DropdownMenu
          onOpenChangeComplete={(open) => {
            if (open) return;
            const next = afterMenu.current;
            afterMenu.current = null;
            next?.();
          }}
        >
          <DropdownMenuTrigger
            render={
              <Button
                ref={menuRef}
                size="icon-sm"
                variant="ghost"
                aria-label={t("inbox.actions.more")}
              >
                <Icons.Ellipsis aria-hidden className="size-4" />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-60">
            {layout.visible.map((key, index) => (
              <DropdownMenuItem
                key={key}
                className={index === 0 ? "xl:hidden" : "min-[90rem]:hidden"}
                disabled={busy}
                onClick={() => runFromMenu(key)}
              >
                {actionItems[key].icon}
                {actionItems[key].label}
              </DropdownMenuItem>
            ))}
            {layout.overflow.map((key) => (
              <DropdownMenuItem
                key={key}
                disabled={busy}
                onClick={() => runFromMenu(key)}
              >
                {actionItems[key].icon}
                {actionItems[key].label}
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem
              className="lg:hidden"
              onClick={() => (afterMenu.current = onOpenSheet)}
            >
              <Icons.UserRound aria-hidden />
              {t("inbox.contact.toggle")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => (afterMenu.current = () => setLabelsOpen(true))}
            >
              <Icons.Tag aria-hidden />
              {t("inbox.labels.edit")}
            </DropdownMenuItem>
            <MacroMenu
              organizationId={organizationId}
              conversationId={conversation.id}
            />
            <DropdownMenuSeparator />
            <RatingItems
              organizationId={organizationId}
              conversation={conversation}
              canManage={canManage}
              onSaveCase={() => (afterMenu.current = () => setSavingCase(true))}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <LabelPicker
        organizationId={organizationId}
        conversation={conversation}
        canManage={canManage}
        open={labelsOpen}
        onOpenChange={setLabelsOpen}
        anchor={menuRef}
      />
      <HandBackDialog
        open={handingBack}
        onOpenChange={setHandingBack}
        onReply={() => {
          if (!onReply()) primaryRef.current?.focus();
        }}
        onConfirm={giveBack}
      />
      {savingCase ? (
        <SaveCaseDialog
          organizationId={organizationId}
          agentId={conversation.agentId}
          conversationId={conversation.id}
          onClose={() => setSavingCase(false)}
        />
      ) : null}
    </ThreadBar>
  );
}

/**
 * The bar over a conversation in every state (#1058). On narrow screens it has
 * the only way back to the list, so it also shows while the conversation loads
 * and when it cannot be shown. One 64 px row; larger text may wrap it.
 */
export function ThreadBar({
  backHref,
  className,
  children,
}: {
  backHref: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <header
      className={cn(
        "flex min-h-16 shrink-0 flex-wrap items-center gap-1 border-b px-1 lg:gap-2 lg:px-5",
        className,
      )}
    >
      <Link
        href={backHref}
        aria-label={t("inbox.back")}
        className={
          buttonVariants({ variant: "ghost", size: "icon-sm" }) +
          " max-sm:-me-1 lg:hidden"
        }
      >
        <Icons.ArrowLeft aria-hidden className="rtl:-scale-x-100" />
      </Link>
      {children}
    </header>
  );
}
