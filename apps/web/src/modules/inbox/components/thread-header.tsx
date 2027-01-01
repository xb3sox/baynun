"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { isolate } from "~/modules/agents/lib/knowledge";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { formatRelativeTime } from "../lib/format";
import { ONE_LINE } from "../lib/one-line";
import { SLA_PRIORITIES } from "../lib/sla";
import {
  actionsFor,
  contactLabel,
  statusSentence,
  threadActionLayout,
} from "../lib/state";
import { useInboxMutations } from "../lib/use-inbox-mutations";
import { useNow } from "../lib/use-now";
import { CONTACT_PANEL_ID } from "./contact-panel";
import { HandlingStatus } from "./conversation-meta";
import { HandBackDialog } from "./hand-back-dialog";
import { MacroMenu } from "./macro-menu";
import { SlaBadge } from "./sla-badge";
import { LabelPicker } from "./thread-labels";
import { RatingItems, SaveCaseDialog } from "./thread-rating";

import type { HandoffAction } from "../lib/api";
import type { StatusSentence, ThreadAction } from "../lib/state";
import type { ConversationDetail, ConversationSummary } from "../lib/types";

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
  isQuiet = false,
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
  /** The filled button is elsewhere now: a draft is ready to send. */
  isQuiet?: boolean;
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
      icon: <Icons.UserCheck aria-hidden />,
      run: () => runAction(() => onAction("takeover")),
    },
    "resume-ai": {
      label: t("inbox.actions.resumeAi"),
      icon: <Icons.Undo2 aria-hidden className="rtl:-scale-x-100" />,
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
      icon: <Icons.RotateCcw aria-hidden />,
      run: () => runAction(() => onAction("reopen")),
    },
    "assign-me": {
      label: t("inbox.actions.assignMe"),
      icon: <Icons.UserRound aria-hidden />,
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
  const sentence = statusSentence(conversation, currentUserId);
  const assignee = isolate(
    conversation.assignee?.name ?? conversation.assignee?.email ?? "",
  );
  // What the short word of the state does not say.
  const statusWords: Partial<Record<StatusSentence, React.ReactNode>> = {
    ai: t("inbox.status.ai"),
    mine: (
      <ShortWhenNarrow short={t("inbox.status.withYou")}>
        {t("inbox.status.mine")}
      </ShortWhenNarrow>
    ),
    // Isolated, so a name in the other script keeps its place.
    other: (
      <ShortWhenNarrow short={t("inbox.status.with", { name: assignee })}>
        {t("inbox.status.other", { name: assignee })}
      </ShortWhenNarrow>
    ),
    waiting: (
      <ShortWhenNarrow
        short={
          // The list's word, down to the smallest phones.
          <>
            <span className="@max-[10.5rem]:hidden">
              {t("inbox.handling.waitingShort")}
            </span>
            <span className="@[10.5rem]:hidden">
              {t("inbox.status.waiting")}
            </span>
          </>
        }
      >
        {t("inbox.handling.waiting")}
      </ShortWhenNarrow>
    ),
  };
  const slaState = conversation.sla?.current?.state;

  return (
    <ThreadBar backHref={backHref}>
      {/* The name keeps some width; larger text moves the actions below it. */}
      <div className="@container flex min-w-0 flex-1 basis-16 flex-col">
        <h2
          ref={titleRef}
          tabIndex={-1}
          dir="auto"
          title={name}
          className={cn(
            ONE_LINE,
            "type-title max-w-full self-start outline-none",
          )}
        >
          {name}
        </h2>
        <div className="flex min-w-0 items-center gap-2 text-xs whitespace-nowrap">
          <HandlingStatus
            status={conversation.status}
            className="max-w-full"
            detail={
              conversation.waitingSince ? (
                <time dateTime={conversation.waitingSince}>
                  {formatRelativeTime(
                    conversation.waitingSince,
                    i18n.language,
                    now,
                    "narrow",
                  )}
                </time>
              ) : null
            }
          >
            {statusWords[sentence]}
          </HandlingStatus>
          {/* Only when it asks for something; the record column has it too. */}
          {slaState === "at_risk" || slaState === "breached" ? (
            <span
              className={cn(
                "shrink-0 max-md:hidden",
                panelOpen && "min-[90rem]:hidden",
              )}
            >
              <SlaBadge sla={conversation.sla} />
            </span>
          ) : null}
        </div>
      </div>
      {/* One next step; everything else is in the menu (#1058). */}
      <div
        ref={groupRef}
        role="group"
        aria-label={t("inbox.actionsLabel")}
        className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2 max-sm:gap-0"
      >
        {layout.primary ? (
          <Button
            ref={primaryRef}
            size="sm"
            variant={
              layout.primary === "takeover" && !isQuiet ? "default" : "outline"
            }
            focusableWhenDisabled
            // On a phone the waiting state needs the room.
            className={cn(disabledStyle, "max-sm:px-2 max-[25rem]:px-1.5")}
            disabled={busy}
            onClick={actionItems[layout.primary].run}
          >
            <span className="contents max-sm:hidden lg:max-2xl:hidden">
              {actionItems[layout.primary].icon}
            </span>
            {actionItems[layout.primary].label}
          </Button>
        ) : null}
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
            <FlagItems
              organizationId={organizationId}
              conversation={conversation}
            />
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

/** Fewer words where the header is narrow, so none of them is cut. */
function ShortWhenNarrow({
  short,
  children,
}: {
  short: React.ReactNode;
  children: string;
}) {
  return (
    <>
      <span className="@max-[17rem]:hidden">{children}</span>
      <span className="@[17rem]:hidden">{short}</span>
    </>
  );
}

/** Pin and priority: the whole team sees them, and the list sorts by them. */
function FlagItems({
  organizationId,
  conversation,
}: {
  organizationId: string;
  conversation: Pick<ConversationSummary, "id" | "pinned" | "priority">;
}) {
  const { t } = useTranslation("dashboard");
  const { flagConversation } = useInboxMutations(organizationId);
  const target = { organizationId, conversationId: conversation.id };

  return (
    <>
      <DropdownMenuItem
        disabled={flagConversation.isPending}
        onClick={() =>
          flagConversation.mutate({ ...target, pinned: !conversation.pinned })
        }
      >
        {conversation.pinned ? (
          <Icons.PinOff aria-hidden />
        ) : (
          <Icons.Pin aria-hidden />
        )}
        {conversation.pinned ? t("inbox.unpin") : t("inbox.pin")}
      </DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={flagConversation.isPending}>
          <Icons.Flag aria-hidden className="text-muted-foreground" />
          {t("inbox.priority")}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-44">
          <DropdownMenuRadioGroup
            value={conversation.priority}
            onValueChange={(next) => {
              const priority = SLA_PRIORITIES.find((item) => item === next);
              if (priority && priority !== conversation.priority) {
                flagConversation.mutate({ ...target, priority });
              }
            }}
          >
            {SLA_PRIORITIES.map((priority) => (
              <DropdownMenuRadioItem key={priority} value={priority}>
                {t(`inbox.sla.priorities.${priority}`)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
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
        "flex min-h-16 shrink-0 flex-wrap items-center gap-1 border-b px-1 max-sm:gap-0.5 lg:gap-2 lg:px-5",
        className,
      )}
    >
      <Link
        href={backHref}
        aria-label={t("inbox.back")}
        className={
          buttonVariants({ variant: "ghost", size: "icon-sm" }) +
          " max-sm:-ms-1 max-sm:-me-2 lg:hidden"
        }
      >
        <Icons.ArrowLeft aria-hidden className="rtl:-scale-x-100" />
      </Link>
      {children}
    </header>
  );
}
