import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Marker, MarkerContent } from "@workspace/ui-web/marker";
import {
  Message,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from "@workspace/ui-web/message";
import { SourcePill } from "@workspace/ui-web/source-pill";
import { Textarea } from "@workspace/ui-web/textarea";

import { ChatMessage } from "~/modules/agents/components/chat-message";
import { ConfirmAction } from "~/modules/channels/components/confirm-action";
import { emailReplyOf } from "~/modules/channels/lib/email";
import {
  telegramImagePath,
  telegramPartsOf,
} from "~/modules/channels/lib/telegram";
import {
  formatCallDuration,
  voiceCallEventOf,
  voiceTransferEventOf,
} from "~/modules/channels/lib/voice";

import { formatClock } from "../lib/format";
import { ONE_LINE } from "../lib/one-line";
import { answerSourcesOf } from "../lib/sources";
import {
  appointmentEventOf,
  deliveryErrorCode,
  deliveryProviderOf,
  emailFailureReasonKey,
  isAppointmentNotice,
  failureReasonKey,
  metaFailureReasonKey,
  retryActionFor,
  systemEventKey,
  telegramFailureReasonKey,
} from "../lib/state";
import { languageName, translatedText } from "../lib/translation";
import { AppointmentChange } from "./appointment-change";
import { CallRecording } from "./call-recording";
import { CollisionNotice } from "./collision-notice";
import { MessageAttachments, Thumbnail } from "./message-attachments";

import type { AnswerSource } from "../lib/sources";
import type { DeliveryThreadInfo, HandoverReason } from "../lib/state";
import type { TranslatedText } from "../lib/translation";
import type { InboxMessage } from "../lib/types";
import type { EmailReply } from "~/modules/channels/lib/email";
import type { TelegramMessageParts } from "~/modules/channels/lib/telegram";

/** The name and the time start where the words in the bubble start. */
const BUBBLE_EDGE = "px-[0.9375rem]";

export function MessageItem({
  message,
  organizationId,
  channel,
  currentUserId,
  assigneeName,
  assigneeId,
  delivery,
  retrying = false,
  onRetry,
  approving = false,
  onApprove,
  collision = false,
  onReviewCollision,
  notSeen = false,
  startsGroup = true,
  endsGroup = true,
  isMainAction = true,
  handoverReason = null,
}: {
  message: InboxMessage;
  organizationId: string;
  channel: string;
  currentUserId: string | undefined;
  assigneeId: string | null | undefined;
  assigneeName: string | null | undefined;
  /** Delivery rules of a push channel (WhatsApp, Telegram, email); none otherwise. */
  delivery?: DeliveryThreadInfo | null;
  retrying?: boolean;
  onRetry?: (acceptDuplicateRisk: boolean) => void;
  approving?: boolean;
  /** Sends an email draft (edited text when given); rejects on failure. */
  onApprove?: (content?: string, acceptCollision?: boolean) => Promise<unknown>;
  /** Someone else replied since the thread opened: the approval waits. */
  collision?: boolean;
  onReviewCollision?: () => void;
  /** A staff reply the visitor's chat has not loaded yet. */
  notSeen?: boolean;
  /** First of a turn: names the sender. Always said to screen readers. */
  startsGroup?: boolean;
  /** Last of a turn: shows the time. Always said to screen readers. */
  endsGroup?: boolean;
  /** Approving this draft is the one filled button of the conversation. */
  isMainAction?: boolean;
  /** Why the agent asked for a person, on the line that says it did. */
  handoverReason?: HandoverReason | null;
}) {
  const { t, i18n } = useTranslation("dashboard");
  // Translated messages (issue #516): the other version is one click away.
  const [alternate, setAlternate] = useState(false);
  const time = formatClock(message.createdAt, i18n.language);

  if (message.senderType === "system") {
    const systemEvent = systemEventKey(message.content, message.senderRef);
    const callEvent = voiceCallEventOf(message.metadata);
    const transferEvent = voiceTransferEventOf(message.metadata);
    const appointmentEvent = appointmentEventOf(message);
    return (
      <>
        <Marker className="mt-4 justify-center px-2 text-xs">
          <MarkerContent dir="auto" className="text-center text-balance">
            {appointmentEvent ? (
              <AppointmentChange
                event={appointmentEvent}
                organizationId={organizationId}
                conversationId={message.conversationId}
              />
            ) : transferEvent ? (
              t(
                transferEvent.status === "connected"
                  ? "inbox.voiceTransfer.connected"
                  : transferEvent.callbackNumber
                    ? "inbox.voiceTransfer.callback"
                    : "inbox.voiceTransfer.noAnswer",
                { number: transferEvent.callbackNumber },
              )
            ) : callEvent ? (
              t(`inbox.voiceCall.${callEvent.status}`, {
                duration: formatCallDuration(callEvent.durationSeconds),
              })
            ) : systemEvent === "handoff" && handoverReason ? (
              t(`inbox.reason.${handoverReason}`)
            ) : systemEvent ? (
              t(`inbox.systemEvents.${systemEvent}`)
            ) : (
              message.content
            )}{" "}
            <span aria-hidden>·</span>{" "}
            <time dateTime={message.createdAt} className="whitespace-nowrap">
              <bdi>{time}</bdi>
            </time>
            {transferEvent?.summary ? (
              <span className="block" dir="auto">
                {transferEvent.summary}
              </span>
            ) : null}
          </MarkerContent>
        </Marker>
        {callEvent ? <CallRecording attachments={message.attachments} /> : null}
      </>
    );
  }

  const isVisitor = message.senderType === "visitor";
  const isNote = message.senderType === "note";
  const isAi = message.senderType === "agent";
  const isMe = !!currentUserId && message.senderRef === currentUserId;
  const isStaffReply = message.senderType === "human";
  const emailReply =
    isAi || isStaffReply ? emailReplyOf(message.metadata) : null;
  // An appointment notice's email retries on its own: staff cannot re-send it.
  const isRetryable = !(
    channel === "email" && isAppointmentNotice(message.metadata)
  );
  const sources = answerSourcesOf(message);
  const translated = isNote ? null : translatedText(message, alternate);
  const isTelegram = channel === "telegram";
  const telegram = isTelegram ? telegramPartsOf(message.metadata) : null;

  const sender = isVisitor
    ? t("inbox.senders.visitor")
    : isAi
      ? t("inbox.senders.agent")
      : isMe
        ? t("inbox.senders.you")
        : message.senderRef && message.senderRef === assigneeId && assigneeName
          ? assigneeName
          : t("inbox.senders.staff");

  const align = isVisitor ? "start" : "end";
  const canApprove =
    isAi &&
    emailReply?.state === "draft" &&
    message.deliveryStatus === "pending" &&
    !!onApprove;

  return (
    <Message align={align} className={startsGroup ? "mt-4" : "mt-1"}>
      <MessageContent className="gap-1">
        <MessageHeader
          className={cn(
            BUBBLE_EDGE,
            "gap-1.5 font-normal",
            isNote && "text-warning font-medium",
            !startsGroup && "sr-only",
          )}
        >
          {isNote ? (
            <Icons.StickyNote aria-hidden className="size-3.5" />
          ) : null}
          <span className={ONE_LINE}>
            {isNote ? `${t("inbox.senders.note")} · ` : null}
            <bdi>{sender}</bdi>
          </span>
        </MessageHeader>
        {/* A picture or a file can come without a word. */}
        {message.content.trim() ? (
          <ChatMessage
            text={translated?.text ?? message.content}
            align={align}
            variant={
              isVisitor
                ? "secondary"
                : isNote
                  ? "note"
                  : isAi
                    ? "ai"
                    : "outline"
            }
            // Markdown has its own line height: every bubble keeps the bubble's.
            className={cn(
              isNote && "border-dashed",
              isAi &&
                "[&_.typeset-chat,&_.typeset-chat_[dir=rtl]]:leading-[inherit]",
            )}
            // Agent replies are markdown; everything else is shown as typed.
            markdown={isAi}
          />
        ) : null}
        <MessageAttachments
          attachments={message.attachments}
          align={align}
          hidesImages={telegram?.hasInboundImage}
        />
        {translated ? (
          <TranslationToggle
            translated={translated}
            alternate={alternate}
            align={align}
            onToggle={() => setAlternate((on) => !on)}
          />
        ) : null}
        {telegram ? (
          <TelegramParts
            parts={telegram}
            isVisitor={isVisitor}
            imageSrc={telegramImagePath(organizationId, message.id)}
          />
        ) : null}
        {sources ? <AnswerSources sources={sources} /> : null}
        <MessageFooter
          className={cn(
            BUBBLE_EDGE,
            "gap-2 font-normal",
            !endsGroup && "sr-only",
          )}
        >
          <time dateTime={message.createdAt}>{time}</time>
          {message.deliveryStatus === "pending" &&
          isStaffReply &&
          emailReply?.state !== "sending" ? (
            <span>{t("inbox.thread.queued")}</span>
          ) : null}
          {notSeen ? <span>{t("inbox.thread.notSeen")}</span> : null}
          {message.deliveryStatus === "failed" ? (
            <span className="text-destructive">{t("inbox.thread.failed")}</span>
          ) : null}
          {/* A staff email is never a draft: it is queued, or it failed. */}
          {emailReply &&
          message.deliveryStatus !== "failed" &&
          (isAi || emailReply.state !== "draft") ? (
            <span>
              {t(`inbox.emailDraft.state.${emailReply.state}`, {
                to: emailReply.to ?? "",
              })}
            </span>
          ) : null}
        </MessageFooter>
        {canApprove ? (
          <EmailDraftActions
            content={message.content}
            reply={emailReply}
            approving={approving}
            isMainAction={isMainAction}
            onApprove={onApprove}
            collision={collision}
            onReviewCollision={onReviewCollision}
          />
        ) : null}
        {message.deliveryStatus === "failed" && delivery ? (
          <FailureDetails
            message={message}
            delivery={delivery}
            provider={deliveryProviderOf(channel)}
            retrying={retrying}
            onRetry={isRetryable ? onRetry : undefined}
          />
        ) : null}
      </MessageContent>
    </Message>
  );
}

/**
 * Approve / Edit & send for an AI email draft. Nothing reaches the customer
 * until staff send it; a refused send stays a draft with its error shown.
 */
function EmailDraftActions({
  content,
  reply,
  approving,
  isMainAction,
  onApprove,
  collision,
  onReviewCollision,
}: {
  content: string;
  reply: EmailReply;
  approving: boolean;
  isMainAction: boolean;
  onApprove: (content?: string, acceptCollision?: boolean) => Promise<unknown>;
  collision: boolean;
  onReviewCollision?: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const editorId = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(content);
  const trimmed = text.trim();
  const edited =
    editing && trimmed && trimmed !== content.trim() ? trimmed : undefined;

  const send = (acceptCollision = false) => {
    // Errors are toasted by the mutation; the draft stays open for a retry.
    onApprove(edited, acceptCollision || undefined).then(
      () => setEditing(false),
      () => undefined,
    );
  };

  // While someone else's reply waits to be read, that comes first.
  const sendVariant = isMainAction && !collision ? "default" : "outline";

  return (
    <div className="mt-1 flex w-full flex-col items-end gap-2 text-xs">
      {reply.lastError ? (
        <p role="note" className="text-destructive">
          {t("inbox.emailDraft.lastError")}
        </p>
      ) : null}
      {collision ? (
        <CollisionNotice
          busy={approving}
          onSendAnyway={() => send(true)}
          onReview={() => onReviewCollision?.()}
        />
      ) : null}
      {editing ? (
        <form
          className="flex w-full flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed) send();
          }}
        >
          <label htmlFor={editorId} className="sr-only">
            {t("inbox.emailDraft.editLabel")}
          </label>
          <Textarea
            id={editorId}
            dir="auto"
            value={text}
            maxLength={20_000}
            disabled={approving}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={approving}
              onClick={() => {
                setText(content);
                setEditing(false);
              }}
            >
              {t("inbox.emailDraft.cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant={sendVariant}
              disabled={approving || !trimmed}
            >
              <Icons.SendHorizontal aria-hidden className="rtl:-scale-x-100" />
              {t("inbox.emailDraft.send")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={approving}
            onClick={() => setEditing(true)}
          >
            <Icons.Pencil aria-hidden />
            {t("inbox.emailDraft.edit")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={sendVariant}
            disabled={approving}
            onClick={() => send()}
          >
            <Icons.Check aria-hidden />
            {t("inbox.emailDraft.approve")}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Under a translated message (issue #516): which language it came from or
 * went out in, and one click to the other version.
 */
function TranslationToggle({
  translated,
  alternate,
  align,
  onToggle,
}: {
  translated: TranslatedText;
  alternate: boolean;
  align: "start" | "end";
  onToggle: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const language = translated.messageLanguage
    ? languageName(translated.messageLanguage, i18n.language)
    : null;
  const caption =
    translated.kind === "sent"
      ? language
        ? t("inbox.translation.sentIn", { language })
        : t("inbox.translation.sent")
      : language
        ? t("inbox.translation.translatedFrom", { language })
        : t("inbox.translation.translated");
  return (
    <div
      className={cn(
        "text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs",
        align === "end" && "justify-end",
      )}
    >
      <Icons.Languages aria-hidden className="size-3.5" />
      <span>{caption}</span>
      <Button
        type="button"
        size="xs"
        variant="link"
        className="px-1"
        aria-pressed={alternate}
        onClick={onToggle}
      >
        {translated.showsOriginal
          ? t("inbox.translation.showTranslation")
          : t("inbox.translation.showOriginal")}
      </Button>
    </div>
  );
}

/**
 * The stored sources under an AI answer, the ones the customer saw. A pill
 * opens the quoted passage, or the address of a cited web page.
 */
function AnswerSources({ sources }: { sources: AnswerSource[] }) {
  const { t } = useTranslation("dashboard");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = sources.find((source) => source.key === openKey);
  if (sources.length === 0) return null;
  return (
    <div className="mt-1 flex max-w-[80%] flex-col items-end gap-1.5 self-end">
      <div className="flex max-w-full flex-wrap justify-end gap-1.5 pointer-coarse:gap-y-4">
        {sources.map((source) => {
          const name = source.name ?? t("inbox.sources.heading");
          const label = t("inbox.sources.sourceLabel", {
            index: source.index,
            name,
          });
          const isOpen = source.key === openKey;
          return (
            <SourcePill
              key={source.key}
              name={name}
              aria-label={
                source.page === null
                  ? label
                  : `${label}, ${t("inbox.sources.page", { page: source.page })}`
              }
              aria-pressed={isOpen}
              // Quieter than the answer. A finger still gets 44 px around it.
              className="border-panel-edge bg-card relative h-7 gap-1.5 px-2.5 text-[0.8125rem] pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-2.25"
              onClick={() => setOpenKey(isOpen ? null : source.key)}
            />
          );
        })}
      </div>
      {open ? (
        <blockquote
          dir="auto"
          className="bg-muted text-foreground max-w-full rounded-md p-3 text-sm wrap-anywhere"
        >
          {open.url ? (
            <a
              href={open.url}
              target="_blank"
              rel="noopener noreferrer"
              dir="ltr"
              className="underline underline-offset-4"
            >
              {open.url}
            </a>
          ) : (
            open.quote
          )}
        </blockquote>
      ) : null}
    </div>
  );
}

/**
 * Why a WhatsApp, Telegram, Messenger, Instagram or email reply was not
 * delivered, and a retry.
 */
function FailureDetails({
  message,
  delivery,
  provider,
  retrying,
  onRetry,
}: {
  message: InboxMessage;
  delivery: DeliveryThreadInfo;
  provider: "whatsapp" | "telegram" | "meta" | "email";
  retrying: boolean;
  onRetry?: (acceptDuplicateRisk: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const code = deliveryErrorCode(message.metadata);
  const reason =
    provider === "telegram"
      ? t(`inbox.failure.telegram.reasons.${telegramFailureReasonKey(code)}`)
      : provider === "meta"
        ? t(`inbox.failure.meta.reasons.${metaFailureReasonKey(code)}`)
        : provider === "email"
          ? t(`inbox.failure.email.reasons.${emailFailureReasonKey(code)}`)
          : t(`inbox.failure.reasons.${failureReasonKey(code)}`);
  const retry = onRetry ? retryActionFor(message, delivery) : "none";
  const retryButton = (
    <Button type="button" size="xs" variant="outline" disabled={retrying}>
      <Icons.RotateCcw aria-hidden className="rtl:-scale-x-100" />
      {t("inbox.failure.retry")}
    </Button>
  );

  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
      <p role="note" className="text-destructive">
        {reason}
      </p>
      {retry === "retry" ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={retrying}
          onClick={() => onRetry?.(false)}
        >
          <Icons.RotateCcw aria-hidden className="rtl:-scale-x-100" />
          {t("inbox.failure.retry")}
        </Button>
      ) : retry === "confirm" ? (
        <ConfirmAction
          trigger={retryButton}
          title={t("inbox.failure.confirmTitle")}
          description={t(
            provider === "whatsapp"
              ? "inbox.failure.confirmDescription"
              : `inbox.failure.${provider}.confirmDescription`,
          )}
          confirmLabel={t("inbox.failure.confirmRetry")}
          pending={retrying}
          onConfirm={() => onRetry?.(true)}
        />
      ) : null}
    </div>
  );
}

/**
 * What a Telegram message carries besides its text: the customer's photo
 * (loaded through the API, never from Telegram), a button tap, or the image
 * link and buttons a staff reply sent.
 */
function TelegramParts({
  parts,
  isVisitor,
  imageSrc,
}: {
  parts: TelegramMessageParts;
  isVisitor: boolean;
  imageSrc: string;
}) {
  const { t } = useTranslation("dashboard");
  if (isVisitor) {
    return (
      <>
        {parts.hasInboundImage ? (
          <Thumbnail src={imageSrc} alt={t("inbox.telegram.imageAlt")} />
        ) : null}
        {parts.isButtonPress ? (
          <p className="text-muted-foreground flex items-center gap-1 text-xs">
            <Icons.MousePointerClick aria-hidden className="size-3.5" />
            {t("inbox.telegram.buttonPress")}
          </p>
        ) : null}
      </>
    );
  }
  if (!parts.imageUrl && parts.buttons.length === 0) return null;
  return (
    <div className="flex flex-col items-end gap-1.5 text-xs">
      {parts.imageUrl ? (
        <p className="text-muted-foreground flex max-w-full items-center gap-1">
          <Icons.ImageIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="sr-only">{t("inbox.telegram.imageSent")}</span>
          <a
            href={parts.imageUrl}
            target="_blank"
            rel="noopener noreferrer"
            dir="ltr"
            className={cn(ONE_LINE, "underline-offset-4 hover:underline")}
          >
            {parts.imageUrl}
          </a>
        </p>
      ) : null}
      {parts.buttons.length > 0 ? (
        <ul
          aria-label={t("inbox.telegram.buttonsSent")}
          className="flex flex-wrap justify-end gap-1.5"
        >
          {parts.buttons.map((label, index) => (
            <li
              // Labels may repeat; their order is what Telegram shows.
              key={`${index}-${label}`}
              dir="auto"
              className="rounded-md border px-2 py-0.5"
            >
              {label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
