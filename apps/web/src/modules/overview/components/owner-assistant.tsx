"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@workspace/ui-web/input-group";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { isolate } from "~/modules/common/records/format";
import { TurboLink } from "~/modules/common/turbo-link";

import {
  ASSISTANT_QUESTION_MAX,
  assistantErrorKey,
  assistantHistory,
  ownerAssistant,
  replyToText,
} from "../lib/assistant";

import type {
  AssistantAnswer,
  AssistantProposal,
  AssistantTurn,
  ReportLocale,
} from "../lib/assistant";

type Paths = ReturnType<typeof pathsConfig.dashboard.organization>;

type Turn =
  | { id: string; role: "user"; content: string }
  | { id: string; role: "assistant"; answer: AssistantAnswer };

const SUGGESTIONS = ["unanswered", "followUp", "summary"] as const;

/**
 * Issue #512: owners and admins ask about their workspace. Answers link to
 * the conversations they come from; suggested changes apply only on a click,
 * through the same APIs as the inbox and agent pages. It fills the sheet it
 * stands in: the answers scroll, the question box stays.
 */
export function OwnerAssistant({
  organizationId,
  slug,
}: {
  organizationId: string;
  slug: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const locale: ReportLocale = i18n.language === "en" ? "en" : "ar";
  const paths = pathsConfig.dashboard.organization(slug);
  const inputId = useId();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const ask = useMutation({
    ...ownerAssistant.mutations.ask,
    onSuccess: (answer) => {
      setTurns((current) => [
        ...current,
        { id: crypto.randomUUID(), role: "assistant", answer },
      ]);
    },
    onError: (failure, variables) => {
      setError(t(`home.assistant.error.${assistantErrorKey(failure)}`));
      // Drop the unanswered question so it can be asked again.
      setTurns((current) =>
        current.at(-1)?.role === "user" ? current.slice(0, -1) : current,
      );
      setQuestion(variables.messages.at(-1)?.content ?? "");
    },
  });

  const submit = (text: string) => {
    const content = text.trim();
    if (!content || ask.isPending) return;
    const history: AssistantTurn[] = turns.map((turn) =>
      turn.role === "user"
        ? { role: "user", content: turn.content }
        : { role: "assistant", content: replyToText(turn.answer.reply) },
    );
    setError(null);
    setQuestion("");
    setTurns((current) => [
      ...current,
      { id: crypto.randomUUID(), role: "user", content },
    ]);
    ask.mutate({
      organizationId,
      locale,
      messages: assistantHistory(history, content),
    });
  };

  const canAsk = !!question.trim() && !ask.isPending;

  // The newest turn stays in view, as in any chat.
  useEffect(() => {
    const end = endRef.current;
    if (!end || (turns.length === 0 && !ask.isPending && !error)) return;
    end.scrollTop = end.scrollHeight;
  }, [turns.length, ask.isPending, error]);

  return (
    <div data-testid="owner-assistant" className="flex min-h-0 flex-1 flex-col">
      <div
        ref={endRef}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4"
      >
        {turns.length === 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground text-[0.8125rem]">
              {t("home.assistant.suggestionsLabel")}
            </p>
            <div className="flex flex-col items-start gap-2">
              {SUGGESTIONS.map((key) => (
                <Button
                  key={key}
                  type="button"
                  variant="outline"
                  className="h-auto min-h-9 max-w-full py-1.5 text-start font-normal whitespace-normal max-md:min-h-11"
                  disabled={ask.isPending}
                  onClick={() => submit(t(`home.assistant.suggestions.${key}`))}
                >
                  {t(`home.assistant.suggestions.${key}`)}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <ol className="flex flex-col gap-5" aria-live="polite">
            {turns.map((turn) => (
              <li key={turn.id} className="flex flex-col gap-1">
                <span className="text-muted-foreground text-[0.8125rem] font-medium">
                  {turn.role === "user"
                    ? t("home.assistant.you")
                    : t("home.assistant.assistant")}
                </span>
                {turn.role === "user" ? (
                  <p
                    dir="auto"
                    className="text-sm wrap-anywhere whitespace-pre-wrap"
                  >
                    {turn.content}
                  </p>
                ) : (
                  <AssistantReply
                    answer={turn.answer}
                    organizationId={organizationId}
                    paths={paths}
                  />
                )}
              </li>
            ))}
            {ask.isPending && (
              <li className="text-muted-foreground flex items-center gap-2 text-sm">
                <Spinner className="size-4" />
                {t("home.assistant.thinking")}
              </li>
            )}
          </ol>
        )}
      </div>

      <form
        className="flex flex-col gap-2 border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault();
          submit(question);
        }}
      >
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <label htmlFor={inputId} className="sr-only">
          {t("home.assistant.label")}
        </label>
        <InputGroup className="rounded-lg">
          <InputGroupTextarea
            id={inputId}
            rows={1}
            // What is typed picks its own direction; the hint keeps the page's.
            dir={question ? "auto" : undefined}
            value={question}
            maxLength={ASSISTANT_QUESTION_MAX}
            placeholder={t("home.assistant.placeholder")}
            className="max-h-40 min-h-11 w-full py-2.5 md:text-sm md:leading-6"
            // Not disabled: that would drop the focus, and a phone's keyboard.
            readOnly={ask.isPending}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              // Enter asks; Shift+Enter adds a line. Not while composing
              // (an input method still picking a word).
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submit(question);
              }
            }}
          />
          <InputGroupAddon align="block-end">
            {turns.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={ask.isPending}
                onClick={() => {
                  setTurns([]);
                  setError(null);
                }}
              >
                {t("home.assistant.startOver")}
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              className="ms-auto"
              // Filled only when it is the next thing to do.
              variant={canAsk ? "default" : "outline"}
              disabled={!canAsk}
            >
              {ask.isPending ? <Spinner className="size-4" /> : null}
              {t("home.assistant.send")}
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
    </div>
  );
}

function AssistantReply({
  answer,
  organizationId,
  paths,
}: {
  answer: AssistantAnswer;
  organizationId: string;
  paths: Paths;
}) {
  const { t } = useTranslation("dashboard");
  const untitled = t("home.assistant.untitled");

  return (
    <div className="flex flex-col gap-3">
      <p dir="auto" className="text-sm wrap-anywhere whitespace-pre-wrap">
        {answer.reply.map((part, index) =>
          part.type === "text" ? (
            <span key={index}>{part.text}</span>
          ) : (
            <TurboLink
              key={index}
              href={paths.inbox.conversation(part.conversationId)}
              className="text-primary font-medium underline-offset-4 hover:underline"
            >
              <bdi dir="auto">{part.title ?? untitled}</bdi>
            </TurboLink>
          ),
        )}
      </p>

      {answer.conversations.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-muted-foreground text-[0.8125rem] font-medium">
            {t("home.assistant.sources")}
          </p>
          <ul className="flex flex-wrap gap-2">
            {answer.conversations.map((conversation) => (
              <li key={conversation.id}>
                <TurboLink
                  href={paths.inbox.conversation(conversation.id)}
                  className="hover:bg-muted focus-visible:outline-ring inline-flex min-h-8 max-w-64 items-center rounded-md border px-2.5 text-[0.8125rem] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:min-h-11"
                >
                  <bdi dir="auto" className="truncate">
                    {conversation.contactName ?? conversation.title ?? untitled}
                  </bdi>
                </TurboLink>
              </li>
            ))}
          </ul>
        </div>
      )}

      {answer.proposals.length > 0 && (
        <div className="flex flex-col gap-2">
          <div>
            <p className="text-sm font-medium">
              {t("home.assistant.proposals")}
            </p>
            <p className="text-muted-foreground text-[0.8125rem]">
              {t("home.assistant.proposalsHint")}
            </p>
          </div>
          <ul className="divide-border flex flex-col divide-y border-y">
            {answer.proposals.map((proposal) => (
              <ProposalItem
                key={proposal.id}
                proposal={proposal}
                organizationId={organizationId}
                untitled={untitled}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ProposalItem({
  proposal,
  organizationId,
  untitled,
}: {
  proposal: AssistantProposal;
  organizationId: string;
  untitled: string;
}) {
  const { t } = useTranslation("dashboard");
  const apply = useMutation({
    ...ownerAssistant.mutations.apply,
    onSuccess: () => {
      toast.add({ title: t("home.assistant.appliedToast"), type: "success" });
    },
    onError: () => {
      toast.add({ title: t("home.assistant.applyError"), type: "error" });
    },
  });
  const isApplied = apply.isSuccess;
  const label =
    proposal.action === "resolve_conversation"
      ? t("home.assistant.action.resolve_conversation", {
          title: isolate(proposal.title ?? untitled),
        })
      : proposal.action === "set_priority"
        ? t("home.assistant.action.set_priority", {
            title: isolate(proposal.title ?? untitled),
            priority: t(`home.assistant.priority.${proposal.priority}`),
          })
        : t("home.assistant.action.dismiss_question", {
            question: isolate(proposal.question),
          });

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-muted-foreground text-[0.8125rem]">
          <bdi dir="auto">{proposal.reason}</bdi>
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant={isApplied ? "ghost" : "outline"}
        disabled={apply.isPending || isApplied}
        onClick={() => apply.mutate({ organizationId, proposal })}
      >
        {apply.isPending ? (
          <Spinner className="size-4" />
        ) : isApplied ? (
          <Icons.Check className="size-4" />
        ) : null}
        {isApplied ? t("home.assistant.applied") : t("home.assistant.apply")}
      </Button>
    </li>
  );
}
