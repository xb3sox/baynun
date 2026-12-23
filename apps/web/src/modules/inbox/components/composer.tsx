"use client";

import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import {
  buildTelegramExtras,
  EMPTY_TELEGRAM_EXTRAS,
  MAX_TELEGRAM_IMAGE_URL_CHARS,
  validateTelegramExtras,
} from "~/modules/channels/lib/telegram";

import { inbox } from "../lib/api";
import {
  insertCannedReply,
  matchCannedReplies,
  slashTokenAt,
} from "../lib/canned";
import { composerModeFor, replyAccessFor } from "../lib/state";
import { CannedPicker, cannedOptionId } from "./canned-picker";
import { CollisionNotice } from "./collision-notice";
import { ManageCannedDialog } from "./manage-canned-dialog";

import type { CannedReply, SlashToken } from "../lib/canned";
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
  childTicket = false,
  channel,
  whatsapp,
  telegram = false,
  replyWindowClosed = false,
  isSending,
  canTranslate = false,
  onSend,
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
  /** A child ticket (issue #518) takes internal notes only. */
  childTicket?: boolean;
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
  isSending: boolean;
  /** Auto-translate is on for this member (issue #516): offer it on replies. */
  canTranslate?: boolean;
  /** Resolves when the message is stored, so the draft is only then cleared. */
  onSend: (input: {
    content: string;
    internal: boolean;
    translate: boolean;
    extras?: TelegramExtras;
    acceptCollision?: boolean;
  }) => Promise<unknown>;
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

  const access = replyAccessFor(status, { channel, childTicket });
  const blocked =
    access === "blocked_ai" ||
    access === "blocked_closed" ||
    access === "blocked_external" ||
    access === "blocked_child" ||
    access === "blocked_chatwoot";
  const windowClosed = replyWindowClosed && !blocked;
  const disabled = !note && (blocked || windowClosed);
  // Outside the WhatsApp 24h window only an approved template can be sent.
  const templateOnly =
    !note && !blocked && composerModeFor(whatsapp) === "template";
  const content = draft.trim();
  const canSend = !disabled && !isSending && content.length > 0;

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
      ? `${t(`inbox.composer.${BLOCKED_KEY[access]}`)} ${t("inbox.composer.blockedNoteOnly")}`
      : windowClosed
        ? `${t("inbox.composer.metaWindowClosed")} ${t("inbox.composer.blockedNoteOnly")}`
        : access === "takeover"
          ? t("inbox.composer.takeoverHint")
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
    try {
      await onSend({
        content,
        internal: note,
        translate,
        ...(sentExtras ? { extras: sentExtras } : {}),
        ...(acceptCollision ? { acceptCollision } : {}),
      });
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
  const audience = (
    <div
      className="bg-muted grid grid-cols-2 gap-1 rounded-xl p-1"
      role="group"
      aria-label={
        t("inbox.composer.replyLabel") + " / " + t("inbox.composer.noteToggle")
      }
    >
      {(["reply", "note"] as const).map((target) => (
        <Button
          key={target}
          type="button"
          variant="ghost"
          className={cn(
            "h-auto min-h-11 px-1 text-sm whitespace-normal",
            mode === target && "bg-background text-primary shadow-xs",
            note && target === "note" && "text-warning",
          )}
          aria-pressed={mode === target}
          disabled={isSending}
          onClick={() => {
            setBrowsing(false);
            setNote(target === "note");
          }}
        >
          {target === "note" && (
            <Icons.StickyNote aria-hidden className="size-4" />
          )}
          {target === "reply"
            ? t("inbox.composer.replyLabel")
            : t("inbox.composer.noteToggle")}
        </Button>
      ))}
    </div>
  );

  return (
    <>
      <Container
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
        className={cn(
          "flex flex-col gap-2 border-t p-3",
          note && "bg-warning/10 border-warning/50 border-t-2",
        )}
      >
        {audience}
        {whatsapp?.optedOut && !note ? (
          <p role="note" className="text-muted-foreground text-xs">
            {t("inbox.composer.optedOut")}
          </p>
        ) : null}
        {templateOnly ? (
          templateComposer
        ) : (
          <>
            {collision && !note ? (
              <CollisionNotice
                busy={isSending}
                onSendAnyway={() => void submit({ acceptCollision: true })}
                onReview={() => onReviewCollision?.()}
              />
            ) : null}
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
                onRetry={() => void cannedQuery.refetch()}
                onManage={() => {
                  setBrowsing(false);
                  if (slash) setDismissedAt(slash.start);
                  setManageOpen(true);
                }}
              />
            ) : null}
            <Textarea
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
              disabled={disabled}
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
              className={cn(
                "max-h-40 min-h-16",
                note && "border-warning/60 border-dashed",
              )}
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
            {hint ? (
              <p
                id={hintId}
                className={cn(
                  "min-w-0 text-sm",
                  (blocked || windowClosed) && !note
                    ? "text-foreground"
                    : "text-muted-foreground",
                )}
              >
                {hint}
              </p>
            ) : null}
            {/* One row of actions (#288): canned replies, send —
                the same row at every size. At 390 the admin's manage action
                folds into an overflow menu instead of wrapping. */}
            <div className="flex items-center gap-1">
              {note ? null : (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  disabled={disabled || isSending}
                  aria-label={t("inbox.canned.open")}
                  title={t("inbox.canned.open")}
                  onClick={openPicker}
                >
                  <Icons.Slash aria-hidden />
                </Button>
              )}
              {canTranslate && !note ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  disabled={disabled || isSending}
                  aria-pressed={translateReply}
                  aria-label={t("inbox.translation.translateReply")}
                  title={t("inbox.translation.translateReply")}
                  onClick={() => setTranslateReply((on) => !on)}
                >
                  <Icons.Languages
                    aria-hidden
                    className={cn("size-4", translateReply && "text-primary")}
                  />
                </Button>
              ) : null}
              {telegram && !note ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  disabled={disabled || isSending}
                  aria-pressed={extrasOpen}
                  aria-expanded={extrasOpen}
                  aria-controls={extrasOpen ? extrasId : undefined}
                  aria-label={t("inbox.telegram.extrasToggle")}
                  title={t("inbox.telegram.extrasToggle")}
                  onClick={() => {
                    setExtrasOpen((open) => !open);
                    setExtrasErrors({});
                  }}
                >
                  <Icons.ImageIcon aria-hidden />
                </Button>
              ) : null}
              <span className="min-w-0 flex-1" aria-hidden />
              {/* Overflow at 390 (#288): the admin actions that fold into one
                  menu below `sm`, so the action row itself never wraps. Wider
                  screens reach manage from the canned picker instead. */}
              {canManage ? (
                <span className="hidden max-sm:block">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t("inbox.actions.more")}
                        >
                          <Icons.Ellipsis aria-hidden className="size-4" />
                        </Button>
                      }
                    />
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem onClick={() => setManageOpen(true)}>
                        <Icons.Tag aria-hidden className="size-4" />
                        {t("inbox.canned.manage")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </span>
              ) : null}
              <Button
                type="submit"
                size="sm"
                className="min-h-11"
                disabled={!canSend}
              >
                <Icons.SendHorizontal
                  aria-hidden
                  className="rtl:-scale-x-100"
                />
                {note ? t("inbox.composer.addNote") : t("inbox.composer.send")}
              </Button>
            </div>
          </>
        )}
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

/** Image link and button labels for a Telegram reply (one label per line). */
function TelegramExtrasFields({
  id,
  value,
  errors,
  disabled,
  onChange,
}: {
  id: string;
  value: TelegramExtrasDraft;
  errors: TelegramExtrasErrors;
  disabled: boolean;
  onChange: (next: TelegramExtrasDraft) => void;
}) {
  const { t } = useTranslation("dashboard");
  const imageId = `${id}-imageUrl`;
  const buttonsId = `${id}-buttons`;
  const imageError = errors.imageUrl
    ? t("inbox.telegram.errors.imageUrl")
    : null;
  const buttonsError = errors.buttons
    ? t(`inbox.telegram.errors.${errors.buttons}`)
    : null;

  return (
    <fieldset
      id={id}
      className="grid gap-3 rounded-md border p-3 sm:grid-cols-2"
      disabled={disabled}
    >
      <legend className="sr-only">{t("inbox.telegram.extrasToggle")}</legend>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={imageId}>{t("inbox.telegram.imageUrl")}</Label>
        <Input
          id={imageId}
          type="url"
          dir="ltr"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          className="text-start"
          placeholder="https://"
          maxLength={MAX_TELEGRAM_IMAGE_URL_CHARS}
          value={value.imageUrl}
          aria-invalid={imageError ? true : undefined}
          aria-describedby={`${imageId}-hint${imageError ? ` ${imageId}-error` : ""}`}
          onChange={(e) => onChange({ ...value, imageUrl: e.target.value })}
        />
        <p id={`${imageId}-hint`} className="text-muted-foreground text-xs">
          {t("inbox.telegram.imageUrlHint")}
        </p>
        {imageError ? (
          <p
            id={`${imageId}-error`}
            role="alert"
            className="text-destructive text-xs"
          >
            {imageError}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={buttonsId}>{t("inbox.telegram.buttons")}</Label>
        <Textarea
          id={buttonsId}
          dir="auto"
          rows={3}
          value={value.buttons}
          className="min-h-16"
          aria-invalid={buttonsError ? true : undefined}
          aria-describedby={`${buttonsId}-hint${buttonsError ? ` ${buttonsId}-error` : ""}`}
          onChange={(e) => onChange({ ...value, buttons: e.target.value })}
        />
        <p id={`${buttonsId}-hint`} className="text-muted-foreground text-xs">
          {t("inbox.telegram.buttonsHint")}
        </p>
        {buttonsError ? (
          <p
            id={`${buttonsId}-error`}
            role="alert"
            className="text-destructive text-xs"
          >
            {buttonsError}
          </p>
        ) : null}
      </div>
      {errors.caption ? (
        <p role="alert" className="text-destructive text-xs sm:col-span-2">
          {t("inbox.telegram.errors.caption")}
        </p>
      ) : null}
    </fieldset>
  );
}
