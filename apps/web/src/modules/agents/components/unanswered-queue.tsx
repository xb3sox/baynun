"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Accordion } from "@workspace/ui-web/accordion";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import { neverLoaded } from "~/modules/inbox/lib/api";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { checkPermission } from "~/modules/organization/hooks/use-permission";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { inquiriesPath, openInquiriesQuery } from "../lib/inquiries";
import { isolate } from "../lib/knowledge";
import { useAddedToast } from "./knowledge-form";
import {
  AnswerableQuestion,
  ConversationLink,
  questionId,
  QuestionText,
} from "./unanswered-question";
import { UnansweredSkeleton } from "./unanswered-skeleton";

import type { Inquiry } from "../lib/inquiries";

/** Never everything at once: this many rows, and as many more on request. */
const PAGE_SIZE = 20;

/**
 * Issue #90: questions the agent could not answer, grouped by a normalised
 * question (most asked first). Answering one adds it as a Q&A source;
 * ignoring one hides it for good.
 */
export function UnansweredQueue({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const organization = useActiveOrganization();
  const orgId = organization.activeOrganization?.id ?? "";
  const mayAnswer = checkPermission(organization, {
    knowledge: ["create"],
  }).allowed;
  const { openTest } = useAgentWorkspace();
  const query = useQuery(openInquiriesQuery(orgId, agentId));
  const { answer, ignore } = useQuestionActions(orgId, agentId, openTest);

  // Until somebody opens or closes one, the first is open.
  const [chosen, setChosen] = useState<string | null>();
  // Kept here, so a half-written answer stays while another question is open.
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [ignoring, setIgnoring] = useState<Inquiry | null>(null);
  const [isAskingIgnore, setIsAskingIgnore] = useState(false);
  const testButton = useRef<HTMLButtonElement>(null);

  /** The question that left the list last, and the one whose turn it is. */
  const [turn, setTurn] = useState<{ after: string; id?: string }>();
  const isNextTurn =
    turn !== undefined &&
    !query.data?.inquiries.some(({ id }) => id === turn.after);
  // The focus moves on once the page shows the list without it.
  useEffect(() => {
    if (!isNextTurn) return;
    const next = turn?.id
      ? document.getElementById(questionId(turn.id))
      : testButton.current;
    next?.focus();
  }, [turn, isNextTurn]);

  if (neverLoaded(query)) {
    return (
      <ErrorRetry
        title={t("agents.unanswered.error")}
        description={t("loadError.fix")}
        retryLabel={t("records.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  if (!query.data || organization.isMemberLoading) {
    return <UnansweredSkeleton />;
  }

  const questions = [...query.data.inquiries].sort(
    (a, b) => b.occurrenceCount - a.occurrenceCount,
  );
  const shown = questions.slice(0, limit);
  const open = chosen === undefined ? questions[0]?.id : chosen;

  /** The question left the list: the next one opens and takes the focus. */
  const moveOn = (id: string) => {
    const index = questions.findIndex((question) => question.id === id);
    const next = questions[index + 1] ?? questions[index - 1];
    setChosen(next?.id ?? null);
    setDrafts(({ [id]: _done, ...rest }) => rest);
    setTurn({ after: id, id: next?.id });
  };

  return (
    <section
      aria-labelledby="unanswered-title"
      className="flex min-w-0 flex-col gap-4"
    >
      <h2 id="unanswered-title" className="sr-only">
        {t("agents.unanswered.title")}
      </h2>
      {questions.length === 0 ? (
        <EmptyState
          icon={<Icons.CircleCheck />}
          title={t("agents.unanswered.empty")}
          description={t("agents.unanswered.emptyBody")}
        >
          <Button ref={testButton} variant="outline" onClick={openTest}>
            {t("agents.unanswered.openTest")}
          </Button>
        </EmptyState>
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            {mayAnswer
              ? t("agents.unanswered.description")
              : t("agents.unanswered.member")}
          </p>
          {mayAnswer ? (
            <Accordion
              render={<ul />}
              className="bg-card rounded-xl border"
              value={open ? [open] : []}
              onValueChange={([id]) => setChosen(id ?? null)}
            >
              {shown.map((question) => (
                <AnswerableQuestion
                  key={question.id}
                  question={question}
                  isOpen={question.id === open}
                  draft={drafts[question.id] ?? ""}
                  onDraftChange={(draft) =>
                    setDrafts((all) => ({ ...all, [question.id]: draft }))
                  }
                  isSaving={
                    answer.isPending && answer.variables.id === question.id
                  }
                  hasFailed={
                    answer.isError && answer.variables.id === question.id
                  }
                  onSave={(text) =>
                    answer.mutate(
                      { id: question.id, text },
                      { onSuccess: () => moveOn(question.id) },
                    )
                  }
                  onIgnore={() => {
                    ignore.reset();
                    setIgnoring(question);
                    setIsAskingIgnore(true);
                  }}
                />
              ))}
            </Accordion>
          ) : (
            <ul className="bg-card rounded-xl border">
              {shown.map((question) => (
                <li
                  key={question.id}
                  id={questionId(question.id)}
                  className="flex min-h-14 gap-x-3 gap-y-1.5 px-4 py-2.5 not-last:border-b max-md:flex-col md:items-center md:py-1.5"
                >
                  <QuestionText question={question} />
                  <ConversationLink question={question} />
                </li>
              ))}
            </ul>
          )}
          {questions.length > limit ? (
            <Button
              variant="outline"
              className="self-center"
              onClick={() => setLimit(limit + PAGE_SIZE)}
            >
              {t("records.loadMore")}
            </Button>
          ) : null}
        </>
      )}
      <ConfirmDialog
        open={isAskingIgnore}
        onOpenChange={setIsAskingIgnore}
        title={t("agents.unanswered.ignoreTitle")}
        description={`${isolate(ignoring?.sampleQuestion ?? "")}\n${t("agents.unanswered.ignoreBody")}`}
        confirmLabel={t("agents.unanswered.ignore")}
        destructive
        keepOpen
        pending={ignore.isPending}
        error={ignore.isError ? t("agents.unanswered.ignoreError") : null}
        onConfirm={() => {
          if (!ignoring) return;
          ignore.mutate(ignoring.id, {
            onSuccess: () => {
              setIsAskingIgnore(false);
              moveOn(ignoring.id);
            },
          });
        }}
      />
      <LeaveGuard
        isDirty={Object.values(drafts).some((draft) => draft.trim() !== "")}
      />
    </section>
  );
}

/** Answers or ignores a question. Either way it leaves the list at once. */
function useQuestionActions(
  orgId: string,
  agentId: string,
  onTest: () => void,
) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const sayAdded = useAddedToast(onTest);
  const { queryKey } = openInquiriesQuery(orgId, agentId);

  const send = async (id: string, action: string, body?: object) => {
    const res = await fetch(inquiriesPath(orgId, agentId, `/${id}/${action}`), {
      method: "POST",
      credentials: "include",
      ...(body && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    if (!res.ok) throw new Error(`Failed to ${action} (${res.status})`);
  };

  const leave = async (id: string) => {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(
      queryKey,
      (data) =>
        data && {
          inquiries: data.inquiries.filter((inquiry) => inquiry.id !== id),
        },
    );
    for (const key of [
      queryKey,
      ["agent-analytics", orgId, agentId],
      ["sources", orgId, agentId],
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const answer = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) =>
      send(id, "resolve-qa", { answer: text }),
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async (_, { id }) => {
      await leave(id);
      sayAdded(t("agents.unanswered.answered"));
    },
  });
  const ignore = useMutation({
    mutationFn: (id: string) => send(id, "dismiss"),
    onError: () => undefined,
    onSuccess: async (_, id) => {
      await leave(id);
      toast.add({ title: t("agents.unanswered.ignored"), type: "success" });
    },
  });

  return { answer, ignore };
}
