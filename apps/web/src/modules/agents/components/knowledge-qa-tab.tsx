"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { KNOWLEDGE_MAX_NAME_CHARS } from "@workspace/shared/constants";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Textarea } from "@workspace/ui-web/textarea";

import { buildQaContent } from "../lib/knowledge";
import {
  addInlineSource,
  sourcesKey,
  updateQaSource,
} from "../lib/knowledge-api";
import { FORM, FormFailure, FormSubmit, useAddedToast } from "./knowledge-form";

import type { QaPair } from "../lib/knowledge-api";
import type { CorrectionDraft } from "../lib/playground";

interface PairDraft {
  id: number;
  question: string;
  answer: string;
}

/**
 * Question and answer pairs the agent should answer word for word. With
 * `edit`, the form starts from that set's pairs and saves over it.
 */
export function KnowledgeQaTab({
  orgId,
  agentId,
  initial,
  onAdded,
  onTest,
  onDirtyChange,
  edit,
}: {
  orgId: string;
  agentId: string;
  /** Prefills the form, e.g. "Fix this answer" in the playground. */
  initial?: CorrectionDraft;
  onAdded: () => void;
  /** Offers "Test it" once the answers are saved. */
  onTest?: () => void;
  /** Whether closing the form now would lose something typed. */
  onDirtyChange?: (isDirty: boolean) => void;
  edit?: { sourceId: string; pairs: readonly QaPair[] };
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const addedToast = useAddedToast(onTest);
  // Two of these forms can be on one page: the add sheet and an edit.
  const id = useId();
  const [pairs, setPairs] = useState<PairDraft[]>(() =>
    edit?.pairs.length
      ? edit.pairs.map((pair, index) => ({ id: index + 1, ...pair }))
      : [
          {
            id: 1,
            question: initial?.question ?? "",
            answer: initial?.answer ?? "",
          },
        ],
  );
  const [start] = useState(() => typed(pairs));
  const nextId = useRef(pairs.length + 1);
  const [name, setName] = useState(initial?.name ?? "");
  const [errors, setErrors] = useState<{ name?: string; pairs?: string }>({});
  const lastQuestion = useRef<HTMLTextAreaElement>(null);

  const add = useMutation({
    mutationFn: (content: string) =>
      edit
        ? updateQaSource(orgId, agentId, edit.sourceId, content)
        : addInlineSource(orgId, agentId, {
            name: name.trim(),
            type: "qa",
            contentType: "application/x-qa+json",
            content,
          }),
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      addedToast(
        edit ? t("agents.sources.qa.edit.saved") : t("agents.sources.qa.added"),
      );
      if (!edit) {
        setName("");
        setPairs([{ id: nextId.current++, question: "", answer: "" }]);
      }
      await queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
      onAdded();
    },
  });

  const changePairs = (next: PairDraft[]) => {
    setPairs(next);
    if (errors.pairs) setErrors({ ...errors, pairs: undefined });
    onDirtyChange?.(typed(next) !== start);
  };
  const setPair = (id: number, change: Partial<PairDraft>) =>
    changePairs(
      pairs.map((pair) => (pair.id === id ? { ...pair, ...change } : pair)),
    );

  const submit = () => {
    const built = buildQaContent(pairs);
    const next: typeof errors = {};
    if (!edit && !name.trim()) next.name = t("agents.sources.qa.nameError");
    if (!built.ok) {
      // With one question there is no other one to remove.
      const isHalf = built.reason === "incomplete" && pairs.length === 1;
      next.pairs = t(
        `agents.sources.qa.error.${isHalf ? "empty" : built.reason}`,
      );
    }
    setErrors(next);
    if (next.name || !built.ok) return;
    add.mutate(built.content);
  };

  return (
    <form
      noValidate
      className={FORM}
      onSubmit={(event) => {
        event.preventDefault();
        if (!add.isPending) submit();
      }}
    >
      {!edit && (
        <Field data-invalid={!!errors.name}>
          <FieldLabel htmlFor={`${id}-name`}>
            {t("agents.sources.qa.nameLabel")}
          </FieldLabel>
          <Input
            id={`${id}-name`}
            name="title"
            dir={name ? "auto" : undefined}
            maxLength={KNOWLEDGE_MAX_NAME_CHARS}
            value={name}
            placeholder={t("agents.sources.qa.namePlaceholder")}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? `${id}-name-error` : undefined}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors({ ...errors, name: undefined });
            }}
          />
          {errors.name && (
            <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
          )}
        </Field>
      )}

      <ol className="flex flex-col gap-5">
        {pairs.map((pair, index) => (
          <li
            key={pair.id}
            className="flex flex-col gap-4 not-first:border-t not-first:pt-4"
          >
            <Field>
              {/* One pair needs no number and nothing to remove. */}
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor={`${id}-q-${pair.id}`}>
                  {pairs.length > 1
                    ? t("agents.sources.qa.pairTitle", { index: index + 1 })
                    : t("agents.sources.qa.question")}
                </FieldLabel>
                {pairs.length > 1 && (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="-me-2"
                    aria-label={t("agents.sources.qa.removePair", {
                      index: index + 1,
                    })}
                    onClick={() =>
                      changePairs(pairs.filter((item) => item.id !== pair.id))
                    }
                  >
                    <Icons.Trash />
                  </Button>
                )}
              </div>
              <Textarea
                id={`${id}-q-${pair.id}`}
                ref={index === pairs.length - 1 ? lastQuestion : undefined}
                dir={pair.question ? "auto" : undefined}
                rows={2}
                className="max-h-48 min-h-16 md:text-sm"
                value={pair.question}
                placeholder={t("agents.sources.qa.questionPlaceholder")}
                onChange={(event) =>
                  setPair(pair.id, { question: event.target.value })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-a-${pair.id}`}>
                {t("agents.sources.qa.answer")}
              </FieldLabel>
              <Textarea
                id={`${id}-a-${pair.id}`}
                dir={pair.answer ? "auto" : undefined}
                rows={4}
                className="max-h-96 min-h-24 md:text-sm"
                value={pair.answer}
                placeholder={t("agents.sources.qa.answerPlaceholder")}
                onChange={(event) =>
                  setPair(pair.id, { answer: event.target.value })
                }
              />
            </Field>
          </li>
        ))}
      </ol>

      <Button
        type="button"
        variant="outline"
        className="w-full sm:w-fit"
        onClick={() => {
          changePairs([
            ...pairs,
            { id: nextId.current++, question: "", answer: "" },
          ]);
          // Move focus to the new question once it has rendered.
          requestAnimationFrame(() => lastQuestion.current?.focus());
        }}
      >
        <Icons.Plus />
        {t("agents.sources.qa.addPair")}
      </Button>

      {errors.pairs && (
        <p role="alert" className="text-destructive text-sm">
          {errors.pairs}
        </p>
      )}

      {add.isError && (
        <FormFailure
          title={
            edit
              ? t("agents.sources.qa.edit.failed")
              : t("agents.sources.qa.failed")
          }
          error={add.error}
        />
      )}

      <FormSubmit isPending={add.isPending}>
        {!add.isPending && !edit && <Icons.Plus aria-hidden />}
        {edit
          ? add.isPending
            ? t("agents.sources.qa.edit.saving")
            : t("agents.sources.qa.edit.submit")
          : add.isPending
            ? t("agents.sources.qa.adding")
            : t("agents.sources.qa.submit")}
      </FormSubmit>
    </form>
  );
}

/** What the pairs hold. An empty pair does not count: nothing is lost with it. */
const typed = (pairs: readonly PairDraft[]) =>
  JSON.stringify(
    pairs
      .filter((pair) => pair.question.trim() || pair.answer.trim())
      .map((pair) => [pair.question, pair.answer]),
  );
