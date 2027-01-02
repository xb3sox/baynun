"use client";

import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { InputGroup, InputGroupTextarea } from "@workspace/ui-web/input-group";
import { toast } from "@workspace/ui-web/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui-web/tooltip";

import {
  buildTelegramExtras,
  EMPTY_TELEGRAM_EXTRAS,
  validateTelegramExtras,
} from "~/modules/channels/lib/telegram";
import { isolate } from "~/modules/common/records/format";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { usePublishedHeight } from "~/modules/common/use-published-height";

import { inbox } from "../lib/api";
import {
  insertCannedReply,
  matchCannedReplies,
  slashTokenAt,
} from "../lib/canned";
import { forgetSent, keepDraft, readDraft } from "../lib/kept-draft";
import { composerModeFor, replyAccessFor } from "../lib/state";
import { CannedPicker, cannedOptionId } from "./canned-picker";
import { CollisionNotice } from "./collision-notice";
import { ManageCannedDialog } from "./manage-canned-dialog";
import { Key } from "./shortcuts";
import { TelegramExtrasFields } from "./telegram-extras";

import type { CannedReply, SlashToken } from "../lib/canned";
import type { DraftAttempts, DraftOwner } from "../lib/kept-draft";
import type { ConversationStatus, WhatsAppThreadInfo } from "../lib/state";
import type {
  TelegramExtras,
  TelegramExtrasDraft,
  TelegramExtrasErrors,
} from "~/modules/channels/lib/telegram";

const MAX_LENGTH = 4000;

const BLOCKED_KEY = {
  blocked_ai: "blockedAi",
  blocked_closed: "blockedClosed",
  blocked_external: "blockedExternal",
  blocked_child: "blockedChild",
  blocked_chatwoot: "blockedChatwoot",
} as const;

/** What the keyboard shortcuts (`r`, `n`) can ask of the composer. */
export interface ComposerHandle {
  /** False when a free-form reply is not possible right now. */
  focusReply: () => boolean;
  focusNote: () => boolean;
}

export function Composer({
  organizationId,
  canManage,
  status,
  draftOwner,
  answeredBy = null,
  parentHref = null,
  channel,
  whatsapp,
  telegram = false,
  replyWindowClosed = false,
  unblock = null,
  isSending,
  canTranslate = false,
  onSend,
  onDraftChange,
  templateComposer,
  handleRef,
  onTyping,
  collision = false,
  onReviewCollision,
}: {
  organizationId: string;
  /** Admins and owners may manage canned replies from the picker. */
  canManage: boolean;
  status: ConversationStatus;
  /** Whose draft this is, and for which chat, to keep it until it is sent. */
  draftOwner?: Omit<DraftOwner, "organizationId">;
  /** The teammate who has this conversation, when it is not the reader. */
  answeredBy?: string | null;
  /**
   * Set on a child ticket (issue #518), which takes internal notes only: the
   * conversation where the customer is answered.
   */
  parentHref?: string | null;
  /** The thread's channel: Chatwoot threads are answered in Chatwoot. */
  channel?: string;
  whatsapp?: WhatsAppThreadInfo | null;
  /** Telegram threads can add an image link and buttons to a reply. */
  telegram?: boolean;
  /**
   * Messenger and Instagram (issue #107): Meta's 24h window has closed, so
   * no reply can reach the customer until they message again.
   */
  replyWindowClosed?: boolean;
  /** What opens the reply box while the status keeps it closed. */
  unblock?: { label: string; isBusy: boolean; run: () => void } | null;
  isSending: boolean;
  /** Auto-translate is on for this member (issue #516): offer it on replies. */
  canTranslate?: boolean;
  /** Resolves when the message is stored, so the draft is only then cleared. */
  onSend: (input: {
    content: string;
    draftId: string;
    internal: boolean;
    translate: boolean;
    extras?: TelegramExtras;
    acceptCollision?: boolean;
  }) => Promise<unknown>;
  /** Something is written and can be sent, or no longer. */
  onDraftChange?: (hasDraft: boolean) => void;
  /** Shown instead of the reply box when the WhatsApp window has closed. */
  templateComposer?: React.ReactNode;
  handleRef?: React.Ref<ComposerHandle>;
  /** Each keystroke in a reply, for the typing indicator (issue #517). */
  onTyping?: () => void;
  /** Someone else replied since the thread opened: the reply waits. */
  collision?: boolean;
  onReviewCollision?: () => void;
}) {
  const { t } = useTranslation("dashboard");
  // Separate drafts: a private note must never carry over into a public reply.
  const [drafts, setDrafts] = useState({ reply: "", note: "" });
  const [note, setNote] = useState(false);
  // One retry id per audience. Switching to a note must not lose a reply's id.
  const attempts = useRef<DraftAttempts>({});
  const kept = useKeptDraft(
    draftOwner ? { ...draftOwner, organizationId } : null,
    { ...drafts, isNote: note },
    attempts,
    ({ isNote, attempts: tried, ...restored }) => {
      setDrafts(restored);
      setNote(isNote);
      if (tried) attempts.current = tried;
    },
  );
  // On by default once translation runs for this member; notes never are.
  const [translateReply, setTranslateReply] = useState(true);
  const translate = canTranslate && translateReply && !note;
  const mode = note ? "note" : "reply";
  const draft = drafts[mode];
  const hintId = useId();
  const listId = useId();
  const extrasId = useId();
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [extras, setExtras] = useState<TelegramExtrasDraft>(
    EMPTY_TELEGRAM_EXTRAS,
  );
  const [extrasErrors, setExtrasErrors] = useState<TelegramExtrasErrors>({});
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const access = replyAccessFor(status, {
    channel,
    childTicket: parentHref !== null,
  });
  const blocked =
    access === "blocked_ai" ||
    access === "blocked_closed" ||
    access === "blocked_external" ||
    access === "blocked_child" ||
    access === "blocked_chatwoot";
  // The other reasons are answered somewhere else, with no button for it here.
  const opener =
    !note && (access === "blocked_ai" || access === "blocked_closed")
      ? unblock
      : null;
  const windowClosed = replyWindowClosed && !blocked;
  const disabled = !note && (blocked || windowClosed);
  // Outside the WhatsApp 24h window only an approved template can be sent.
  const templateOnly =
    !note && !blocked && composerModeFor(whatsapp) === "template";
  const content = draft.trim();
  const hasDraft = !disabled && !templateOnly && content.length > 0;
  const canSend = hasDraft && !isSending;
  useEffect(() => {
    onDraftChange?.(hasDraft);
  }, [hasDraft, onDraftChange]);

  // Canned replies: a `/word` at the caret opens the picker.
  const [caret, setCaret] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [manageOpen, setManageOpen] = useState(false);
  // The picker opened from its toolbar button: nothing is written to the
  // draft, so closing it leaves the draft exactly as it was.
  const [browsing, setBrowsing] = useState(false);
  const pendingCaret = useRef<number | null>(null);
  const canPick = !disabled && !templateOnly && !isSending;
  const slash = canPick ? slashTokenAt(draft, caret) : null;
  const token: SlashToken | null =
    slash ??
    (canPick && browsing ? { start: caret, query: "", virtual: true } : null);
  const pickerOpen =
    token !== null && (slash === null || dismissedAt !== token.start);
  const cannedQuery = useQuery({
    ...inbox.queries.cannedResponses(organizationId),
    enabled: pickerOpen,
  });
  const matches = useMemo(
    () =>
      matchCannedReplies(
        cannedQuery.data?.cannedResponses ?? [],
        token?.query ?? "",
      ),
    [cannedQuery.data, token?.query],
  );
  const activeIndex = Math.min(active, Math.max(matches.length - 1, 0));
  // Replies already loaded stay usable if a later refresh fails.
  const showList =
    pickerOpen && cannedQuery.data !== undefined && matches.length > 0;

  // Put the caret after an inserted reply once React has written the value.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (el && pendingCaret.current !== null) {
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  const setDraft = (value: string, nextCaret: number) => {
    delete attempts.current[mode];
    setDrafts((d) => ({ ...d, [mode]: value }));
    setCaret(nextCaret);
    setActive(0);
    setBrowsing(false);
    if (slashTokenAt(value, nextCaret) === null) setDismissedAt(null);
  };

  const pick = (reply: CannedReply) => {
    if (!token) return;
    // Browsing inserts at the caret, apart from the words before it.
    const before = draft.slice(0, caret);
    const body =
      slash === null && before && !/\s$/.test(before)
        ? ` ${reply.body}`
        : reply.body;
    const next = insertCannedReply(draft, token, caret, body);
    // Never cut the draft: say why nothing was inserted and keep it as is.
    if (next.value.length > MAX_LENGTH) {
      toast.add({ title: t("inbox.canned.tooLong"), type: "error" });
      textareaRef.current?.focus();
      return;
    }
    pendingCaret.current = next.caret;
    setDraft(next.value, next.caret);
    textareaRef.current?.focus();
  };

  // Keyboard shortcuts `r` and `n` focus the reply box or the note box.
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (focusTick > 0) textareaRef.current?.focus();
  }, [focusTick]);
  // The button that opened the reply box goes away with it: go on typing there.
  const opening = useRef(false);
  useEffect(() => {
    if (disabled || !opening.current) return;
    opening.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) textareaRef.current?.focus();
  }, [disabled]);
  useImperativeHandle(
    handleRef,
    () => ({
      focusReply: () => {
        // Judged on the thread, not on the mode the box is in right now.
        if (
          blocked ||
          windowClosed ||
          composerModeFor(whatsapp) === "template"
        ) {
          return false;
        }
        setNote(false);
        setFocusTick((n) => n + 1);
        return true;
      },
      focusNote: () => {
        setNote(true);
        setFocusTick((n) => n + 1);
        return true;
      },
    }),
    [blocked, windowClosed, whatsapp],
  );

  // For people without a `/` key at hand (touch keyboards, other layouts).
  const openPicker = () => {
    const at = textareaRef.current?.selectionStart ?? draft.length;
    setCaret(at);
    // A dismissed `/word` at the caret comes back; otherwise browse the list.
    if (slashTokenAt(draft, at)) setDismissedAt(null);
    else setBrowsing(true);
    textareaRef.current?.focus();
  };

  const hint = note
    ? t("inbox.composer.noteHint")
    : blocked
      ? t(`inbox.composer.${BLOCKED_KEY[access]}`)
      : windowClosed
        ? t("inbox.composer.metaWindowClosed")
        : access === "takeover"
          ? t("inbox.composer.takeoverHint")
          : answeredBy
            ? t("inbox.composer.answeredByHint", { name: isolate(answeredBy) })
            : translate
              ? t("inbox.translation.replyHint")
              : null;

  const withExtras = telegram && !note && extrasOpen;
  const submit = async ({ acceptCollision = false } = {}) => {
    if (!canSend) return;
    let sentExtras: TelegramExtras | undefined;
    if (withExtras) {
      const found = validateTelegramExtras(extras, content);
      setExtrasErrors(found);
      const first = (["imageUrl", "buttons"] as const).find((f) => found[f]);
      if (first) {
        document.getElementById(`${extrasId}-${first}`)?.focus();
        return;
      }
      if (found.caption) {
        textareaRef.current?.focus();
        return;
      }
      sentExtras = buildTelegramExtras(extras);
    }
    // A lost response leaves this attempt in place. Changes to translation
    // or Telegram extras also make a new draft, even if the words match.
    const payload = JSON.stringify([content, translate, sentExtras]);
    const previous = attempts.current[mode];
    const attempt =
      previous?.payload === payload
        ? previous
        : { id: crypto.randomUUID(), payload };
    attempts.current[mode] = attempt;
    kept.keep();
    try {
      await onSend({
        content,
        draftId: attempt.id,
        internal: note,
        translate,
        ...(sentExtras ? { extras: sentExtras } : {}),
        ...(acceptCollision ? { acceptCollision } : {}),
      });
      if (attempts.current[mode] === attempt) delete attempts.current[mode];
      kept.sent(mode, draft);
      // Clear only what was sent; the field is read-only while sending.
      setDrafts((d) => (d[mode] === draft ? { ...d, [mode]: "" } : d));
      if (sentExtras) {
        setExtras(EMPTY_TELEGRAM_EXTRAS);
        setExtrasOpen(false);
      }
    } catch {
      // The draft stays so nothing typed is lost; the error toast explains.
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (pickerOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (matches.length === 0) return;
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        // While the picker is open Enter never sends the draft; Shift+Enter
        // still adds a line.
        e.preventDefault();
        const reply = showList ? matches[activeIndex] : undefined;
        if (reply) pick(reply);
        return;
      }
      if (e.key === "Escape") {
        // Closes only the picker, not whatever contains the composer.
        e.preventDefault();
        e.stopPropagation();
        setBrowsing(false);
        if (slash) setDismissedAt(slash.start);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  // The template picker is its own form: never nest it in the reply form,
  // and never let its submit reach the reply handler.
  const Container = templateOnly ? "div" : "form";
  // Notices stay above the box, however tall the reply is.
  const heightRef = usePublishedHeight("--composer-height");
  const audience = (
    <div
      role="group"
      aria-label={
        t("inbox.composer.replyLabel") + " / " + t("inbox.composer.noteToggle")
      }
      className="flex max-w-full shrink-0 flex-wrap gap-1"
    >
      {(["reply", "note"] as const).map((target) => (
        <Button
          key={target}
          type="button"
          size="sm"
          variant="ghost"
          className={cn(
            "text-muted-foreground h-auto min-h-8 px-2.5 max-md:min-w-11",
            mode === target &&
              (note
                ? "bg-warning/15 text-foreground hover:bg-warning/15"
                : "bg-secondary text-foreground hover:bg-secondary"),
          )}
          aria-pressed={mode === target}
          disabled={isSending}
          onClick={() => {
            setBrowsing(false);
            setNote(target === "note");
          }}
        >
          {/* A short word to read, the whole meaning to hear. */}
          <span aria-hidden>
            {target === "reply"
              ? t("inbox.composer.replyTab")
              : t("inbox.composer.noteTab")}
          </span>
          <span className="sr-only">
            {target === "reply"
              ? t("inbox.composer.replyLabel")
              : t("inbox.composer.noteToggle")}
          </span>
        </Button>
      ))}
    </div>
  );

  return (
    <>
      <Container
        ref={heightRef}
        // Browsing ends when focus leaves the composer and its picker, not when
        // it moves between them (Shift+Tab to "Manage replies", Retry).
        onBlur={(e: React.FocusEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setBrowsing(false);
            // A typed `/word` picker closes too, so it cannot keep the inbox
            // shortcuts off after focus has moved on.
            if (slash) setDismissedAt(slash.start);
          }
        }}
        onSubmit={
          templateOnly
            ? undefined
            : (e) => {
                e.preventDefault();
                void submit();
              }
        }
        className="relative mx-auto flex w-full max-w-180 shrink-0 flex-col gap-2 px-3 pt-1 pb-3 md:px-5 md:pb-5"
      >
        {collision && !note && !templateOnly ? (
          <CollisionNotice
            busy={isSending}
            onSendAnyway={() => void submit({ acceptCollision: true })}
            onReview={() => onReviewCollision?.()}
          />
        ) : null}
        {/* It takes its own room: the messages move up, so the one to answer
            stays in sight. */}
        {pickerOpen && token ? (
          <CannedPicker
            listId={listId}
            status={
              cannedQuery.data !== undefined
                ? "ready"
                : cannedQuery.isError
                  ? "error"
                  : "loading"
            }
            replies={matches}
            query={token.query}
            activeIndex={activeIndex}
            canManage={canManage}
            onPick={pick}
            onRetry={() => cannedQuery.refetch()}
            onManage={() => {
              setBrowsing(false);
              if (slash) setDismissedAt(slash.start);
              setManageOpen(true);
            }}
          />
        ) : null}
        {/* One box: who reads it, the text, then its tools and send. A note
            never looks like a reply: the whole box changes. */}
        <InputGroup
          className={cn(
            "h-auto flex-col items-stretch gap-1 rounded-xl p-2",
            note && "border-warning bg-warning-tint border-dashed",
          )}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {audience}
            {/* Beside the tabs. Why nobody can reply is longer: on a phone it
                has its own line, with the button that changes it at the end. */}
            <div
              className={cn(
                "flex min-w-0 flex-1 basis-32 flex-wrap items-center gap-x-3 gap-y-1 empty:hidden",
                opener && "basis-64",
                disabled && "max-sm:basis-full max-sm:ps-2.5",
              )}
            >
              {hint && !templateOnly ? (
                <p
                  id={hintId}
                  className={cn(
                    "min-w-0 flex-1 basis-32 text-xs text-pretty",
                    disabled && !opener && "max-sm:pe-2.5 max-sm:pb-1",
                    disabled || note
                      ? "text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {hint}
                  {disabled && parentHref ? (
                    <>
                      {" "}
                      <Link
                        href={parentHref}
                        className="text-primary inline-flex min-h-6 items-center font-medium underline-offset-4 hover:underline max-md:min-h-11"
                      >
                        {t("inbox.tickets.openParent")}
                      </Link>
                    </>
                  ) : null}
                </p>
              ) : null}
              {opener ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ms-auto data-disabled:pointer-events-none data-disabled:opacity-50"
                  focusableWhenDisabled
                  disabled={opener.isBusy}
                  onClick={() => {
                    opening.current = true;
                    opener.run();
                  }}
                >
                  {opener.label}
                </Button>
              ) : null}
            </div>
          </div>
          {whatsapp?.optedOut && !note ? (
            <p role="note" className="text-muted-foreground px-2.5 text-xs">
              {t("inbox.composer.optedOut")}
            </p>
          ) : null}
          {templateOnly ? (
            templateComposer
          ) : disabled ? null : (
            <>
              <InputGroupTextarea
                ref={textareaRef}
                dir="auto"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value, e.target.selectionStart);
                  if (!note) onTyping?.();
                }}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
                readOnly={isSending}
                onKeyDown={onKeyDown}
                maxLength={MAX_LENGTH}
                aria-controls={showList ? listId : undefined}
                aria-autocomplete={pickerOpen ? "list" : undefined}
                aria-activedescendant={
                  showList ? cannedOptionId(listId, activeIndex) : undefined
                }
                aria-label={
                  note
                    ? t("inbox.composer.noteLabel")
                    : t("inbox.composer.replyLabel")
                }
                aria-describedby={hint ? hintId : undefined}
                placeholder={
                  note
                    ? t("inbox.composer.notePlaceholder")
                    : t("inbox.composer.replyPlaceholder")
                }
                rows={1}
                className="max-h-40 min-h-11 w-full min-w-0 px-2.5 py-2 text-sm max-md:text-base"
              />
              {withExtras ? (
                <TelegramExtrasFields
                  id={extrasId}
                  value={extras}
                  errors={extrasErrors}
                  disabled={isSending}
                  onChange={(next) => {
                    setExtras(next);
                    setExtrasErrors({});
                  }}
                />
              ) : null}
              <div className="flex flex-wrap items-center gap-1">
                {note ? null : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground px-2.5 max-sm:min-w-11"
                    disabled={isSending}
                    onClick={openPicker}
                  >
                    <Icons.FileText aria-hidden />
                    {/* With both other tools a phone has no room for words. */}
                    <span
                      className={cn(
                        telegram && canTranslate && "max-sm:sr-only",
                      )}
                    >
                      {t("inbox.canned.open")}
                    </span>
                    {/* Typing it in the box opens them too. */}
                    <Key
                      aria-hidden
                      className="max-sm:hidden pointer-coarse:hidden"
                    >
                      /
                    </Key>
                  </Button>
                )}
                {canTranslate && !note ? (
                  <ToolButton
                    label={t("inbox.translation.translateReply")}
                    disabled={isSending}
                    aria-pressed={translateReply}
                    onClick={() => setTranslateReply((on) => !on)}
                  >
                    <Icons.Languages aria-hidden />
                  </ToolButton>
                ) : null}
                {telegram && !note ? (
                  <ToolButton
                    label={t("inbox.telegram.extrasToggle")}
                    disabled={isSending}
                    aria-pressed={extrasOpen}
                    aria-expanded={extrasOpen}
                    aria-controls={extrasOpen ? extrasId : undefined}
                    onClick={() => {
                      setExtrasOpen((open) => !open);
                      setExtrasErrors({});
                    }}
                  >
                    <Icons.ImageIcon aria-hidden />
                  </ToolButton>
                ) : null}
                <Button
                  type="submit"
                  size="sm"
                  className="ms-auto scroll-mb-3"
                  // Filled only when it is the next thing to do.
                  variant={canSend && !collision ? "default" : "outline"}
                  disabled={!canSend}
                >
                  {note ? null : (
                    <Icons.SendHorizontal
                      aria-hidden
                      className="rtl:-scale-x-100"
                    />
                  )}
                  {note
                    ? t("inbox.composer.addNote")
                    : t("inbox.composer.send")}
                </Button>
              </div>
            </>
          )}
        </InputGroup>
      </Container>
      {canManage ? (
        <ManageCannedDialog
          organizationId={organizationId}
          open={manageOpen}
          onOpenChange={setManageOpen}
        />
      ) : null}
    </>
  );
}

/** An icon of the reply box, with its name on hover and focus. */
function ToolButton({
  label,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "variant"> & {
  label: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-primary"
            {...props}
          >
            {children}
          </Button>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

interface Written {
  reply: string;
  note: string;
  isNote: boolean;
}

/** Keeps what is written until it is sent, and gives it back on opening. */
function useKeptDraft(
  owner: DraftOwner | null,
  written: Written,
  attempts: React.RefObject<DraftAttempts>,
  onRestore: (restored: Written & { attempts?: DraftAttempts }) => void,
) {
  const { userId, organizationId, conversationId } = owner ?? {};
  const { reply, note, isNote } = written;
  // The session's own data goes first when it ends: remember whose this is.
  const writer = useRef<DraftOwner>(null);
  // Only a change is kept: an empty box says nothing about the one that is
  // kept, and what was forgotten on signing out stays so.
  const last = useRef<Written>({ reply: "", note: "", isNote: false });
  const restore = useEffectEvent(onRestore);

  const keep = () => {
    if (!writer.current) return;
    keepDraft({
      ...writer.current,
      reply,
      note,
      isNote,
      attempts: attempts.current,
    });
  };
  const keepNow = useEffectEvent(keep);

  useEffect(() => {
    const before = writer.current;
    const isOpening =
      !!userId &&
      !!organizationId &&
      !!conversationId &&
      (before?.userId !== userId ||
        before.organizationId !== organizationId ||
        before.conversationId !== conversationId);
    const hasChanged =
      last.current.reply !== reply ||
      last.current.note !== note ||
      last.current.isNote !== isNote;
    if (isOpening) {
      writer.current = { userId, organizationId, conversationId };
      const kept = readDraft(writer.current);
      // What somebody else wrote is not theirs to see, or to send.
      const mine = before ? { reply: "", note: "" } : { reply, note };
      const next = {
        reply: mine.reply || (kept?.reply ?? ""),
        note: mine.note || (kept?.note ?? ""),
      };
      if (next.reply !== reply || next.note !== note) {
        const isWriting = mine.reply !== "" || mine.note !== "";
        restore({
          ...next,
          attempts: isWriting ? undefined : kept?.attempts,
          // Open on the one that has the words.
          isNote: isWriting
            ? isNote
            : next.note !== "" && (next.reply === "" || !!kept?.isNote),
        });
        return;
      }
    }
    last.current = { reply, note, isNote };
    if (isOpening || hasChanged) keepNow();
  }, [userId, organizationId, conversationId, reply, note, isNote]);

  return {
    keep,
    sent: (mode: "reply" | "note", text: string) => {
      if (writer.current) forgetSent(writer.current, mode, text);
    },
  };
}
