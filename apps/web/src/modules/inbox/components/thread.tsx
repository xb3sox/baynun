"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { emailReplyOf } from "~/modules/channels/lib/email";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox, InboxApiError, isGone, neverLoaded } from "../lib/api";
import {
  collisionFields,
  isBaselineReady,
  replyBaselineOf,
  threadMessagesQuery,
} from "../lib/collision";
import { formatDayLabel } from "../lib/format";
import { groupMessages, splitByDay } from "../lib/message-groups";
import {
  actionsFor,
  deliveryThreadOf,
  handoverReasonKey,
  isReplyCollision,
  statusSentence,
  systemEventKey,
} from "../lib/state";
import { isTranslating } from "../lib/translation";
import { useAutoTranslate } from "../lib/use-auto-translate";
import { useConversationActions } from "../lib/use-conversation-actions";
import { usePresenceAnnouncer } from "../lib/use-presence";
import { Composer } from "./composer";
import { MessageItem } from "./message-item";
import { Notice, RetryButton } from "./notice";
import { ThreadPresence } from "./presence-indicator";
import { useAnnounce, useInboxShortcuts } from "./shortcuts";
import { TemplateComposer } from "./template-composer";
import { ThreadBar, ThreadHeader } from "./thread-header";

import type { CollisionCheck } from "../lib/api";
import type { ReplyBaseline } from "../lib/collision";
import type { InboxMessage } from "../lib/types";
import type { ComposerHandle } from "./composer";
import type { TelegramExtras } from "~/modules/channels/lib/telegram";

const STICK_TO_BOTTOM_PX = 96;
/** The newest messages are always drawn, so the thread opens at its end. */
const DRAWN_MESSAGES = 40;

export function Thread({
  organizationId,
  conversationId,
  currentUserId,
  backHref,
  canManage,
  panelOpen,
  onTogglePanel,
  onOpenSheet,
  panel,
}: {
  organizationId: string;
  conversationId: string;
  currentUserId: string | undefined;
  backHref: string;
  canManage: boolean;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onOpenSheet: () => void;
  /** The record column beside the messages, under the shared header. */
  panel: React.ReactNode;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const conversationQuery = useQuery(
    inbox.queries.conversation(organizationId, conversationId),
  );
  const messagesQuery = useInfiniteQuery(
    threadMessagesQuery(organizationId, conversationId),
  );
  const { action, assign, markRead, send, retry, approveDraft, sendTemplate } =
    useConversationActions({
      organizationId,
      conversationId,
      currentUserId,
    });

  // One filled button at a time: a written reply or note, then an email draft
  // that waits for approval, then the header's next step.
  const [hasDraft, setHasDraft] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const announce = useAnnounce();
  // Last acknowledgement sent. Owned here, not by the list, so it survives the
  // list remounting after a failed poll. Thread is keyed by conversation, so it
  // resets when the conversation changes.
  const lastAcknowledged = useRef<Acknowledgement | null>(null);
  const { mutate: sendRead } = markRead;
  const acknowledge = useCallback(
    (next: Acknowledgement) => {
      const last = lastAcknowledged.current;
      // An alert is sent again with a newer message: the server keeps it until
      // what it is about, such as a handoff, is on screen.
      const isAlertSent =
        !next.alertId ||
        (next.alertId === last?.alertId && next.newestId === last.newestId);
      if (
        last?.customerMessageId === next.customerMessageId &&
        (next.unread === 0 || next.unread === last.unread) &&
        isAlertSent
      ) {
        return;
      }
      lastAcknowledged.current = next;
      sendRead(
        { organizationId, conversationId, throughMessageId: next.newestId },
        {
          // Let the next poll or a remount retry after a transient failure.
          onError: () => {
            if (lastAcknowledged.current === next)
              lastAcknowledged.current = null;
          },
        },
      );
    },
    [sendRead, organizationId, conversationId],
  );
  const stickToBottom = useRef(true);
  const [isAtEnd, setIsAtEnd] = useState(true);
  const restoreFrom = useRef<{ height: number; top: number } | null>(null);

  // Pages come newest first; each page is oldest-to-newest. Polling can make
  // pages overlap briefly, so de-duplicate by id.
  const messages = useMemo(() => {
    const seen = new Set<string>();
    const out: InboxMessage[] = [];
    for (const page of [...(messagesQuery.data?.pages ?? [])].reverse()) {
      for (const message of page.messages) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        out.push(message);
      }
    }
    return out;
  }, [messagesQuery.data]);

  const conversation = conversationQuery.data?.conversation;
  const channel = conversation?.channel ?? "";
  const days = useMemo(
    () => splitByDay(groupMessages(messages, { id: conversationId, channel })),
    [messages, conversationId, channel],
  );
  const waitingDraftId = useMemo(
    () => messages.findLast(isWaitingDraft)?.id,
    [messages],
  );
  // Only the latest handover is what the conversation waits for now.
  const handoverId = useMemo(
    () =>
      messages.findLast(
        (message) =>
          message.senderType === "system" &&
          systemEventKey(message.content, message.senderRef) === "handoff",
      )?.id,
    [messages],
  );

  // Auto-translate (issue #516): customer messages arrive in the reader's
  // language; replies can go out in the customer's.
  const translationQuery = useQuery(inbox.queries.translation(organizationId));
  const translating = isTranslating(translationQuery.data);
  useAutoTranslate({
    organizationId,
    conversationId,
    messages,
    language: translating ? (translationQuery.data?.language ?? null) : null,
  });

  // Issue #517: teammates see this user here, and every reply, template and
  // email draft approval is checked against what this user had seen: the
  // thread as first fetched after it opened (never pages cached from an
  // earlier visit), moved on by each own send and by reviewing a collision.
  const announceTyping = usePresenceAnnouncer(organizationId, conversationId);
  const baseline = useRef<ReplyBaseline | null>(null);
  const baselineReady = isBaselineReady(messagesQuery);
  useEffect(() => {
    if (!baseline.current && baselineReady) {
      baseline.current = replyBaselineOf(messages);
    }
  }, [baselineReady, messages]);
  const [collision, setCollision] = useState<Collision | null>(null);
  const reviewCollision = () => {
    // The refreshed thread shows the other reply: what is on screen is seen.
    baseline.current = replyBaselineOf(messages) ?? baseline.current;
    setCollision(null);
    stickToBottom.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  /**
   * After an own send its message is the newest seen (an approval adds none);
   * drafts that still await approval stay watched. "Send anyway" means what
   * is on screen was seen.
   */
  const advanceBaseline = (accepted: boolean, sentId?: string) => {
    const onScreen = replyBaselineOf(messages);
    const before = accepted ? onScreen : baseline.current;
    const seenThroughMessageId = sentId ?? before?.seenThroughMessageId;
    if (!seenThroughMessageId) return;
    const watched = accepted ? [] : (baseline.current?.pendingDraftIds ?? []);
    baseline.current = {
      seenThroughMessageId,
      pendingDraftIds: [
        ...new Set([...watched, ...(onScreen?.pendingDraftIds ?? [])]),
      ],
    };
  };
  /** Sends with what this user had seen; a collision waits for their call. */
  const sendChecked = async <T,>(
    kind: Collision,
    accepted: boolean,
    run: (check: CollisionCheck) => Promise<T>,
  ): Promise<T> => {
    try {
      const result = await run(collisionFields(baseline.current, accepted));
      setCollision(null);
      return result;
    } catch (error) {
      if (error instanceof InboxApiError && isReplyCollision(error)) {
        setCollision(kind);
      }
      throw error;
    }
  };
  const sendMessage = async ({
    acceptCollision = false,
    ...input
  }: {
    content: string;
    draftId: string;
    internal: boolean;
    /** Send in the customer's language (issue #516); still checked. */
    translate: boolean;
    /** Telegram only: an image link and buttons sent with the reply. */
    extras?: TelegramExtras;
    acceptCollision?: boolean;
  }) => {
    if (input.internal) {
      return send.mutateAsync({ organizationId, conversationId, ...input });
    }
    const saved = await sendChecked(
      { kind: "reply" },
      acceptCollision,
      (check) =>
        send.mutateAsync({
          organizationId,
          conversationId,
          ...input,
          ...check,
        }),
    );
    advanceBaseline(acceptCollision, saved.message.id);
    return saved;
  };
  const sendTemplateMessage = async ({
    acceptCollision = false,
    ...input
  }: {
    templateId: string;
    parameters: string[];
    acceptCollision?: boolean;
  }) => {
    const saved = await sendChecked(
      { kind: "template" },
      acceptCollision,
      (check) =>
        sendTemplate.mutateAsync({
          organizationId,
          conversationId,
          ...input,
          ...check,
        }),
    );
    advanceBaseline(acceptCollision, saved.message.id);
    return saved;
  };
  const approveEmailDraft = async (
    messageId: string,
    content: string | undefined,
    acceptCollision = false,
  ) => {
    const sent = await sendChecked(
      { kind: "draft", messageId },
      acceptCollision,
      (check) =>
        approveDraft.mutateAsync({
          organizationId,
          messageId,
          content,
          ...check,
        }),
    );
    advanceBaseline(acceptCollision);
    return sent;
  };

  // Keyboard shortcuts for the open conversation. Each one says what it did
  // (or why it did nothing) through the polite live region.
  const busyNow = action.isPending || assign.isPending;
  const assignedToMe =
    !!currentUserId && conversation?.assignee?.id === currentUserId;
  useInboxShortcuts({
    resolve: () => {
      if (
        !conversation ||
        busyNow ||
        !actionsFor(conversation.status).resolve
      ) {
        announce(t("inbox.shortcuts.announceNotAllowed"));
        return;
      }
      action.mutate(
        { organizationId, conversationId, action: "resolve" },
        { onSuccess: () => announce(t("inbox.actionDone.resolve")) },
      );
    },
    assignMe: () => {
      if (!conversation || !currentUserId || busyNow || assignedToMe) {
        announce(t("inbox.shortcuts.announceNotAllowed"));
        return;
      }
      assign.mutate(
        { organizationId, conversationId, userId: currentUserId },
        { onSuccess: () => announce(t("inbox.actionDone.assignMe")) },
      );
    },
    reply: () =>
      announce(
        composerRef.current?.focusReply()
          ? t("inbox.shortcuts.announceReply")
          : t("inbox.shortcuts.announceNotAllowed"),
      ),
    note: () => {
      composerRef.current?.focusNote();
      announce(t("inbox.shortcuts.announceNote"));
    },
  });

  // On a narrow screen the list is hidden once a thread opens, so focus would
  // fall back to the page. Move it to the thread title instead. On wide
  // screens the list stays visible and keeps focus for arrow-key browsing.
  const focusTitle = useCallback((node: HTMLHeadingElement | null) => {
    const narrow = !window.matchMedia("(min-width: 1024px)").matches;
    if (node && (narrow || document.activeElement === document.body)) {
      node.focus({ preventScroll: true });
    }
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !conversation || messages.length === 0) return;
    if (restoreFrom.current) {
      // Older messages were prepended: keep what the agent was reading in place.
      el.scrollTop =
        el.scrollHeight - restoreFrom.current.height + restoreFrom.current.top;
      restoreFrom.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, conversation]);

  // The reply box grows (saved replies, a long text): the end stays in sight.
  const keepEndInSight = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      scrollRef.current = null;
    };
  }, []);

  const loadOlder = () => {
    const el = scrollRef.current;
    if (el)
      restoreFrom.current = { height: el.scrollHeight, top: el.scrollTop };
    void messagesQuery.fetchNextPage();
  };

  // A failed background poll must not tear down a loaded thread (and the
  // draft in it); only a missing/forbidden conversation or a first-load
  // failure replaces it.
  const notFound = isGone(conversationQuery.error);
  if (notFound || neverLoaded(conversationQuery)) {
    return (
      <div className="flex flex-1 flex-col">
        <ThreadBar backHref={backHref} className="lg:hidden" />
        <Notice
          title={
            notFound ? t("inbox.thread.notFoundTitle") : t("inbox.thread.error")
          }
          description={
            notFound
              ? t("inbox.thread.notFoundDescription")
              : t("loadError.fix")
          }
          action={
            notFound ? (
              <Link
                href={backHref}
                className={buttonVariants({ variant: "outline" })}
              >
                {t("inbox.back")}
              </Link>
            ) : (
              <RetryButton query={conversationQuery} />
            )
          }
        />
      </div>
    );
  }

  if (!conversation) {
    return (
      <ThreadSkeleton
        label={t("inbox.thread.label")}
        backHref={backHref}
        panel={panel}
      />
    );
  }

  const busy = action.isPending || assign.isPending;
  const delivery = deliveryThreadOf(conversation);
  const canDo = actionsFor(conversation.status, conversation.channel);
  const opener = canDo.takeover ? "takeover" : canDo.reopen ? "reopen" : null;
  const unblock = opener
    ? {
        label: t(`inbox.actions.${opener}`),
        isBusy: busy,
        run: () =>
          action.mutate({ organizationId, conversationId, action: opener }),
      }
    : null;
  const handoverReason =
    conversation.status === "waiting" ||
    conversation.status === "human_handling"
      ? handoverReasonKey(conversation.escalationReason)
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ThreadHeader
        organizationId={organizationId}
        canManage={canManage}
        panelOpen={panelOpen}
        onTogglePanel={onTogglePanel}
        onOpenSheet={onOpenSheet}
        conversation={conversation}
        currentUserId={currentUserId}
        backHref={backHref}
        busy={busy}
        isQuiet={hasDraft || waitingDraftId !== undefined}
        titleRef={focusTitle}
        onAction={(name) =>
          action.mutate({ organizationId, conversationId, action: name })
        }
        onAssignMe={() =>
          currentUserId
            ? assign.mutate({
                organizationId,
                conversationId,
                userId: currentUserId,
              })
            : undefined
        }
        onReply={() => composerRef.current?.focusReply() ?? false}
      />

      <div className="flex min-h-0 flex-1">
        {/* With very large text the reply box can outgrow a phone: this column
            then scrolls, and the messages keep some height. */}
        <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          <div
            ref={keepEndInSight}
            role="log"
            aria-label={t("inbox.thread.label")}
            // A scroll container must take focus so keyboard users can scroll
            // it (WCAG 2.1.1, axe scrollable-region-focusable): the documented
            // exception to this rule.
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickToBottom.current =
                el.scrollHeight - el.scrollTop - el.clientHeight <
                STICK_TO_BOTTOM_PX;
              setIsAtEnd(stickToBottom.current);
            }}
            className="focus-visible:outline-ring relative min-h-[min(12rem,30dvh)] flex-1 scroll-pt-10 overflow-y-auto outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
          >
            {/* A readable measure, in the middle of a wide screen. A short
                conversation sits at the bottom, next to the reply box. */}
            <div className="mx-auto flex min-h-full max-w-180 flex-col justify-end px-3 pb-3 md:px-5 md:pb-4">
              {neverLoaded(messagesQuery) ? (
                <Notice
                  title={t("inbox.thread.error")}
                  description={t("loadError.fix")}
                  action={<RetryButton query={messagesQuery} />}
                />
              ) : messagesQuery.isPending ? (
                <MessagesSkeleton />
              ) : (
                <>
                  {messagesQuery.hasNextPage ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground mt-3 self-center"
                      disabled={messagesQuery.isFetchingNextPage}
                      onClick={loadOlder}
                    >
                      {messagesQuery.isFetchingNextPage
                        ? t("inbox.thread.loadingOlder")
                        : t("inbox.thread.loadOlder")}
                    </Button>
                  ) : null}
                  {messages.length === 0 ? (
                    <Notice title={t("inbox.noMessages")} />
                  ) : null}
                  <AcknowledgeRead
                    isAtEnd={isAtEnd}
                    checkedAt={conversationQuery.dataUpdatedAt}
                    alertId={conversation.unreadAlertId}
                    unread={conversation.unreadCount}
                    newestId={messages.at(-1)?.id ?? null}
                    customerMessageId={
                      messages.findLast((m) => m.senderType === "visitor")
                        ?.id ?? null
                    }
                    acknowledge={acknowledge}
                  />
                  {days.map(({ day, startedAt, start, messages: ofDay }) => (
                    <div
                      key={day}
                      className="before:bg-border relative flex flex-col before:absolute before:inset-x-0 before:top-9 before:h-px"
                    >
                      {/* It stays in sight while its messages go by. */}
                      <Badge
                        variant="outline"
                        className="bg-background text-muted-foreground pointer-events-none sticky top-2 z-10 mt-6 min-h-6 self-center px-2.5 font-normal"
                      >
                        {formatDayLabel(startedAt, i18n.language)}
                      </Badge>
                      {ofDay.map(
                        (
                          { message, startsGroup, endsGroup, notSeen },
                          index,
                        ) => (
                          <div
                            key={message.id}
                            className={cn(
                              "flex flex-col",
                              // Older ones are drawn only near the screen.
                              start + index <
                                messages.length - DRAWN_MESSAGES &&
                                "[contain-intrinsic-block-size:auto_80px] [content-visibility:auto] [overflow-clip-margin:4px]",
                            )}
                          >
                            <MessageItem
                              message={message}
                              organizationId={organizationId}
                              channel={conversation.channel}
                              currentUserId={currentUserId}
                              assigneeId={conversation.assignee?.id}
                              assigneeName={conversation.assignee?.name}
                              delivery={delivery}
                              retrying={
                                retry.isPending &&
                                retry.variables?.messageId === message.id
                              }
                              onRetry={(acceptDuplicateRisk) =>
                                retry.mutate({
                                  organizationId,
                                  // A merged conversation's message is retried on its
                                  // own conversation (issue #518).
                                  conversationId: message.conversationId,
                                  messageId: message.id,
                                  acceptDuplicateRisk,
                                })
                              }
                              approving={
                                approveDraft.isPending &&
                                approveDraft.variables?.messageId === message.id
                              }
                              onApprove={(content, acceptCollision) =>
                                approveEmailDraft(
                                  message.id,
                                  content,
                                  acceptCollision,
                                )
                              }
                              collision={
                                collision?.kind === "draft" &&
                                collision.messageId === message.id
                              }
                              onReviewCollision={reviewCollision}
                              notSeen={notSeen}
                              startsGroup={startsGroup}
                              endsGroup={endsGroup}
                              isMainAction={
                                !hasDraft && message.id === waitingDraftId
                              }
                              handoverReason={
                                message.id === handoverId
                                  ? handoverReason
                                  : null
                              }
                            />
                          </div>
                        ),
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>

          <ThreadPresence conversationId={conversationId} />
          <Composer
            // A new conversation starts with an empty draft and reply mode.
            key={conversationId}
            organizationId={organizationId}
            canManage={canManage}
            handleRef={composerRef}
            status={conversation.status}
            draftOwner={
              currentUserId
                ? { userId: currentUserId, conversationId }
                : undefined
            }
            answeredBy={
              statusSentence(conversation, currentUserId) === "other"
                ? (conversation.assignee?.name ?? conversation.assignee?.email)
                : null
            }
            parentHref={
              conversation.parentConversationId === null
                ? null
                : `${backHref}/${conversation.parentConversationId}`
            }
            channel={conversation.channel}
            whatsapp={conversation.whatsapp}
            telegram={conversation.channel === "telegram"}
            replyWindowClosed={conversation.meta?.windowOpen === false}
            unblock={unblock}
            isSending={send.isPending}
            canTranslate={translating}
            templateComposer={
              conversation.whatsapp ? (
                <TemplateComposer
                  organizationId={organizationId}
                  connectionId={conversation.whatsapp.connectionId}
                  optedOut={conversation.whatsapp.optedOut}
                  isSending={sendTemplate.isPending}
                  onDraftChange={setHasDraft}
                  onSend={sendTemplateMessage}
                  collision={collision?.kind === "template"}
                  onReviewCollision={reviewCollision}
                />
              ) : null
            }
            onSend={sendMessage}
            onDraftChange={setHasDraft}
            onTyping={announceTyping}
            collision={collision?.kind === "reply"}
            onReviewCollision={reviewCollision}
          />
        </div>
        {panel}
      </div>
    </div>
  );
}

function ThreadSkeleton({
  label,
  backHref,
  panel,
}: {
  label: string;
  backHref: string;
  /** Its column is there from the start, so the messages keep their place. */
  panel: React.ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ThreadBar backHref={backHref}>
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      </ThreadBar>
      <div className="flex min-h-0 flex-1">
        <div
          role="status"
          aria-label={label}
          className="mx-auto flex w-full max-w-180 flex-1 flex-col justify-end gap-4 px-3 pb-3 md:px-5 md:pb-5"
        >
          <MessagesSkeleton />
          <Skeleton className="h-34 w-full rounded-xl" />
        </div>
        {panel}
      </div>
    </div>
  );
}

function MessagesSkeleton() {
  return (
    <div className="flex w-full flex-col gap-1 pt-4">
      <Skeleton className="rounded-bubble h-10 w-3/5" />
      <Skeleton className="rounded-bubble h-10 w-2/5" />
      <Skeleton className="rounded-bubble ms-auto mt-4 h-20 w-1/2" />
      <Skeleton className="rounded-bubble mt-4 h-10 w-2/5" />
    </div>
  );
}

/** An email the agent wrote that a teammate still has to send. */
function isWaitingDraft(message: InboxMessage): boolean {
  return (
    message.senderType === "agent" &&
    message.deliveryStatus === "pending" &&
    emailReplyOf(message.metadata)?.state === "draft"
  );
}

/**
 * Marks the conversation read through the newest message. It lives inside the
 * rendered message list, so nothing can be acknowledged from cache behind an
 * error state, and it waits until the end of the list is on screen in a
 * visible tab. The server counts only visitor messages after the id, and the
 * call is idempotent.
 * Opening the thread and each new customer message count even with nothing
 * unread: the unread count is shared by the team, but the bell alerts about
 * the conversation are this user's own (issue #1061). For the same reason a
 * thread without messages, such as a new child ticket, is acknowledged too,
 * and so is an alert that comes while the thread is open.
 */
function AcknowledgeRead({
  isAtEnd,
  checkedAt,
  alertId,
  unread,
  newestId,
  customerMessageId,
  acknowledge,
}: Acknowledgement & {
  isAtEnd: boolean;
  /** When the last poll answered, if any: a failed request is retried then. */
  checkedAt: number;
  acknowledge: (next: Acknowledgement) => void;
}) {
  const isTabVisible = useSyncExternalStore(
    onVisibilityChange,
    () => document.visibilityState === "visible",
    () => false,
  );
  const isSeen = isAtEnd && isTabVisible;
  useEffect(() => {
    if (!isSeen || !checkedAt) return;
    acknowledge({ alertId, customerMessageId, newestId, unread });
  }, [
    isSeen,
    checkedAt,
    alertId,
    unread,
    newestId,
    customerMessageId,
    acknowledge,
  ]);
  return null;
}

function onVisibilityChange(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

interface Acknowledgement {
  /** This user's newest unread alert about the conversation, if any. */
  alertId: string | null;
  /** The newest message on screen, if any. */
  newestId: string | null;
  /** The newest customer message on screen, if any. */
  customerMessageId: string | null;
  unread: number;
}

/** Which held send a reply collision belongs to (issue #517). */
type Collision =
  | { kind: "reply" }
  | { kind: "template" }
  | { kind: "draft"; messageId: string };
