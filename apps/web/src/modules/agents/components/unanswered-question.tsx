"use client";

import { useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";

import { pathsConfig } from "~/config/paths";
import { formatDateTime } from "~/modules/common/records/format";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { formatCount } from "~/modules/overview/lib/format";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { charCounter } from "../lib/knowledge";

import type { Inquiry } from "../lib/inquiries";

/** What the API takes. */
const ANSWER_MAX_CHARS = 7500;

/** The row of a question, so the one before can hand it the focus. */
export const questionId = (id: string) => `question-${id}`;

/** What customers asked, how often, and when last. */
export function QuestionText({
  question,
  isCut = false,
}: {
  question: Inquiry;
  /** At most two lines, while it is one of many. */
  isCut?: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { language } = i18n;
  return (
    <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-sm">
      <bdi
        dir="auto"
        className={cn("font-medium wrap-anywhere", isCut && "line-clamp-2")}
      >
        {question.sampleQuestion}
      </bdi>
      <span className="text-muted-foreground text-[0.8125rem] font-normal tabular-nums">
        {t("agents.unanswered.timesAsked", {
          count: question.occurrenceCount,
          formatted: formatCount(question.occurrenceCount, language),
        })}
        {" · "}
        <time
          dateTime={question.lastSeenAt}
          title={formatDateTime(question.lastSeenAt, language)}
        >
          {formatRelativeTime(question.lastSeenAt, language)}
        </time>
      </span>
    </span>
  );
}

/** The conversation where it was asked last: what the customer meant. */
export function ConversationLink({ question }: { question: Inquiry }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  if (!question.lastConversationId || !activeOrganization) return null;
  return (
    <TurboLink
      href={pathsConfig.dashboard
        .organization(activeOrganization.slug)
        .inbox.conversation(question.lastConversationId)}
      aria-describedby={questionId(question.id)}
      className="text-muted-foreground hover:text-foreground focus-visible:outline-ring shrink-0 rounded-sm text-[0.8125rem] underline underline-offset-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:-my-3 max-md:py-3"
    >
      {t("agents.unanswered.openConversation")}
    </TurboLink>
  );
}

/** One question; open, it has the box for its answer. */
export function AnswerableQuestion({
  question,
  isOpen,
  draft,
  onDraftChange,
  isSaving,
  hasFailed,
  onSave,
  onIgnore,
}: {
  question: Inquiry;
  isOpen: boolean;
  draft: string;
  onDraftChange: (draft: string) => void;
  isSaving: boolean;
  /** Its last save did not work. */
  hasFailed: boolean;
  onSave: (answer: string) => void;
  onIgnore: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { publishWaiting } = useAgentWorkspace();
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [isEmpty, setIsEmpty] = useState(false);
  const counter = charCounter(draft, ANSWER_MAX_CHARS);
  const error = isEmpty
    ? t("agents.unanswered.answerEmpty")
    : hasFailed && !isSaving
      ? t("agents.unanswered.answerError")
      : null;

  const save = () => {
    if (isSaving) return;
    const answer = draft.trim();
    setIsEmpty(!answer);
    if (answer) onSave(answer);
    else box.current?.focus();
  };

  return (
    <AccordionItem value={question.id} render={<li />}>
      <AccordionTrigger
        id={questionId(question.id)}
        className="hover:bg-muted/50 min-h-14 gap-3 rounded-xl px-4 py-2.5 hover:no-underline focus-visible:-outline-offset-2 md:py-1.5"
      >
        <QuestionText question={question} isCut={!isOpen} />
      </AccordionTrigger>
      {/* 17 px: the row above has 16 and its border. */}
      <AccordionContent className="px-4.25 pt-4">
        <form
          noValidate
          className="flex max-w-2xl flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Field data-invalid={error !== null}>
            <div className="flex items-center justify-between gap-3">
              <FieldLabel htmlFor={`${id}-answer`}>
                {t("agents.unanswered.answerLabel")}
              </FieldLabel>
              <ConversationLink question={question} />
            </div>
            <Textarea
              ref={box}
              id={`${id}-answer`}
              dir={draft ? "auto" : undefined}
              rows={4}
              maxLength={ANSWER_MAX_CHARS}
              className="max-h-96 min-h-24 md:text-sm"
              value={draft}
              readOnly={isSaving}
              aria-invalid={error !== null}
              aria-describedby={cn(
                questionId(question.id),
                counter.near && `${id}-counter`,
                error && `${id}-error`,
              )}
              onChange={(event) => {
                onDraftChange(event.target.value);
                setIsEmpty(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                if (!event.ctrlKey && !event.metaKey) return;
                event.preventDefault();
                save();
              }}
            />
            {counter.near ? (
              <FieldDescription id={`${id}-counter`}>
                {t("agents.sources.text.counter", {
                  count: formatCount(counter.count, i18n.language),
                  max: formatCount(counter.max, i18n.language),
                })}
              </FieldDescription>
            ) : null}
            {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
          </Field>
          <div className="flex gap-2 max-sm:*:flex-1">
            <Button
              type="submit"
              variant={publishWaiting ? "outline" : "default"}
              disabled={isSaving}
            >
              {isSaving ? <Spinner aria-hidden /> : null}
              {isSaving
                ? t("agents.unanswered.saving")
                : t("agents.unanswered.answer")}
            </Button>
            <Button
              type="button"
              variant={publishWaiting ? "ghost" : "outline"}
              disabled={isSaving}
              onClick={onIgnore}
            >
              {t("agents.unanswered.ignore")}
            </Button>
          </div>
        </form>
      </AccordionContent>
    </AccordionItem>
  );
}
