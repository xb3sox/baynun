"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { KNOWLEDGE_MAX_NAME_CHARS } from "@workspace/shared/constants";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldSet,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { useReasonText } from "../hooks/use-reason-text";
import { ApiError } from "../lib/api-error";
import { buildQaContent } from "../lib/knowledge";
import {
  addInlineSource,
  sourcesKey,
  updateQaSource,
} from "../lib/knowledge-api";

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
  edit,
}: {
  orgId: string;
  agentId: string;
  /** Prefills the form, e.g. "Fix this answer" in the playground. */
  initial?: CorrectionDraft;
  onAdded: () => void;
  edit?: { sourceId: string; pairs: readonly QaPair[] };
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const reasonText = useReasonText();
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
    onSuccess: async () => {
      toast.add({
        title: edit
          ? t("agents.sources.qa.edit.saved")
          : t("agents.sources.qa.added"),
        type: "success",
      });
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

  const setPair = (id: number, change: Partial<PairDraft>) => {
    setPairs((current) =>
      current.map((pair) => (pair.id === id ? { ...pair, ...change } : pair)),
    );
    if (errors.pairs) setErrors({ ...errors, pairs: undefined });
  };

  const submit = () => {
    const built = buildQaContent(pairs);
    const next: typeof errors = {};
    if (!edit && !name.trim()) next.name = t("agents.sources.qa.nameError");
    if (!built.ok) next.pairs = t(`agents.sources.qa.error.${built.reason}`);
    setErrors(next);
    if (next.name || !built.ok) return;
    add.mutate(built.content);
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!add.isPending) submit();
      }}
    >
      {!edit && (
        <Field data-invalid={!!errors.name}>
          <FieldLabel htmlFor="source-qa-name">
            {t("agents.sources.qa.nameLabel")}
          </FieldLabel>
          <Input
            id="source-qa-name"
            name="title"
            dir="auto"
            maxLength={KNOWLEDGE_MAX_NAME_CHARS}
            value={name}
            placeholder={t("agents.sources.qa.namePlaceholder")}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? "source-qa-name-error" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors({ ...errors, name: undefined });
            }}
          />
          {errors.name && (
            <FieldError id="source-qa-name-error">{errors.name}</FieldError>
          )}
        </Field>
      )}

      <ol className="flex flex-col gap-3">
        {pairs.map((pair, index) => (
          <li key={pair.id}>
            <FieldSet className="bg-card rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  {t("agents.sources.qa.pairTitle", { index: index + 1 })}
                </p>
                {pairs.length > 1 && (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("agents.sources.qa.removePair", {
                      index: index + 1,
                    })}
                    onClick={() =>
                      setPairs((current) =>
                        current.filter((item) => item.id !== pair.id),
                      )
                    }
                  >
                    <Icons.Trash />
                  </Button>
                )}
              </div>
              <Field>
                <FieldLabel htmlFor={`source-qa-q-${pair.id}`}>
                  {t("agents.sources.qa.question")}
                </FieldLabel>
                <Textarea
                  id={`source-qa-q-${pair.id}`}
                  ref={index === pairs.length - 1 ? lastQuestion : undefined}
                  dir="auto"
                  rows={2}
                  className="min-h-16"
                  value={pair.question}
                  placeholder={t("agents.sources.qa.questionPlaceholder")}
                  onChange={(event) =>
                    setPair(pair.id, { question: event.target.value })
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`source-qa-a-${pair.id}`}>
                  {t("agents.sources.qa.answer")}
                </FieldLabel>
                <Textarea
                  id={`source-qa-a-${pair.id}`}
                  dir="auto"
                  rows={3}
                  className="min-h-20"
                  value={pair.answer}
                  placeholder={t("agents.sources.qa.answerPlaceholder")}
                  onChange={(event) =>
                    setPair(pair.id, { answer: event.target.value })
                  }
                />
              </Field>
            </FieldSet>
          </li>
        ))}
      </ol>

      <Button
        type="button"
        variant="outline"
        className="w-full sm:w-fit"
        onClick={() => {
          setPairs((current) => [
            ...current,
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
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertTitle className="line-clamp-none">
            {edit
              ? t("agents.sources.qa.edit.failed")
              : t("agents.sources.qa.failed")}
          </AlertTitle>
          <AlertDescription>
            <p dir="auto">
              {add.error instanceof ApiError && add.error.status === 422
                ? reasonText(add.error.message)
                : errorText(add.error)}
            </p>
          </AlertDescription>
        </Alert>
      )}

      <Button
        type="submit"
        disabled={add.isPending}
        className="w-full sm:w-fit"
      >
        {add.isPending ? <Spinner aria-hidden /> : <Icons.Plus />}
        {edit
          ? add.isPending
            ? t("agents.sources.qa.edit.saving")
            : t("agents.sources.qa.edit.submit")
          : add.isPending
            ? t("agents.sources.qa.adding")
            : t("agents.sources.qa.submit")}
      </Button>
    </form>
  );
}
