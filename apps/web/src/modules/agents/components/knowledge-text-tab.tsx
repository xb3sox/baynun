"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { KNOWLEDGE_MAX_NAME_CHARS } from "@workspace/shared/constants";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";

import { charCounter } from "../lib/knowledge";
import { addInlineSource, sourcesKey } from "../lib/knowledge-api";
import { FORM, FormBar, FormFailure, useAddedToast } from "./knowledge-form";

/** The limit is far away for almost everybody: count only when it is near. */
const COUNT_FROM = 0.8;

/** Lets a parent tell when a text is still being added (to hold navigation). */
export const addTextSourceKey = (orgId: string, agentId: string) =>
  ["add-text-source", orgId, agentId] as const;

/** Paste a policy, FAQ or any text; it is indexed like a file. */
export function KnowledgeTextTab({
  orgId,
  agentId,
  onAdded,
  onTest,
  firstRun,
}: {
  orgId: string;
  agentId: string;
  onAdded: () => void;
  /** Offers "Test it" once the text is added. */
  onTest?: () => void;
  /**
   * For somebody's very first text. It is saved under `name`: a title is one
   * question too many here. `otherwise` is the way on without a text.
   */
  firstRun?: {
    name: string;
    label: string;
    placeholder: string;
    submit: string;
    otherwise: React.ReactNode;
  };
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const addedToast = useAddedToast(onTest);
  const [typedName, setName] = useState("");
  const name = firstRun?.name ?? typedName;
  const [content, setContent] = useState("");
  const [errors, setErrors] = useState<{ name?: string; content?: string }>({});
  const counter = charCounter(content);
  const showsCounter = counter.count > counter.max * COUNT_FROM;
  const number = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });

  const add = useMutation({
    mutationKey: addTextSourceKey(orgId, agentId),
    mutationFn: () =>
      addInlineSource(orgId, agentId, {
        name: name.trim(),
        type: "text",
        contentType: "text/plain",
        content,
      }),
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      // The next step says it, and the message would cover its Send button.
      if (!firstRun) addedToast(t("agents.sources.text.added"));
      setName("");
      setContent("");
      await queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
      onAdded();
    },
  });

  const submit = () => {
    const next: typeof errors = {};
    if (!name.trim()) next.name = t("agents.sources.text.nameError");
    if (!content.trim()) next.content = t("agents.sources.text.contentError");
    else if (counter.over) {
      next.content = t("agents.sources.text.tooLong", {
        max: number.format(counter.max),
      });
    }
    setErrors(next);
    if (next.name || next.content) return;
    add.mutate();
  };

  return (
    <form
      // Sent before the page is ready, a text must not land in the address.
      method="post"
      noValidate
      className={FORM}
      onSubmit={(event) => {
        event.preventDefault();
        if (!add.isPending) submit();
      }}
    >
      {!firstRun && (
        <Field data-invalid={!!errors.name}>
          <FieldLabel htmlFor="source-text-name">
            {t("agents.sources.text.nameLabel")}
          </FieldLabel>
          <Input
            id="source-text-name"
            name="title"
            dir={name ? "auto" : undefined}
            maxLength={KNOWLEDGE_MAX_NAME_CHARS}
            value={name}
            placeholder={t("agents.sources.text.namePlaceholder")}
            aria-invalid={!!errors.name}
            aria-describedby={
              errors.name ? "source-text-name-error" : undefined
            }
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors({ ...errors, name: undefined });
            }}
          />
          {errors.name && (
            <FieldError id="source-text-name-error">{errors.name}</FieldError>
          )}
        </Field>
      )}

      <Field data-invalid={!!errors.content}>
        <FieldLabel
          htmlFor="source-text-content"
          className={firstRun && "sr-only"}
        >
          {firstRun?.label ?? t("agents.sources.text.contentLabel")}
        </FieldLabel>
        <Textarea
          id="source-text-content"
          name="content"
          dir={content ? "auto" : undefined}
          rows={8}
          // A long text scrolls in its own box, so the button stays near.
          className={cn(
            "max-h-96 min-h-40 md:text-sm",
            firstRun && "bg-card resize-none",
          )}
          value={content}
          placeholder={
            firstRun?.placeholder ?? t("agents.sources.text.contentPlaceholder")
          }
          aria-invalid={!!errors.content || counter.over}
          aria-describedby={
            [
              showsCounter && "source-text-counter",
              errors.content && "source-text-content-error",
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onChange={(event) => {
            setContent(event.target.value);
            if (errors.content) setErrors({ ...errors, content: undefined });
          }}
        />
        {showsCounter && (
          <FieldDescription
            id="source-text-counter"
            className={counter.over ? "text-destructive" : undefined}
          >
            {t("agents.sources.text.counter", {
              count: number.format(counter.count),
              max: number.format(counter.max),
            })}
          </FieldDescription>
        )}
        {errors.content && (
          <FieldError id="source-text-content-error">
            {errors.content}
          </FieldError>
        )}
      </Field>

      {add.isError && (
        <FormFailure
          title={t("agents.sources.text.failed")}
          error={add.error}
        />
      )}

      <FormBar>
        <Button type="submit" disabled={add.isPending}>
          {add.isPending ? (
            <Spinner aria-hidden />
          ) : (
            !firstRun && <Icons.Plus aria-hidden />
          )}
          {add.isPending
            ? t("agents.sources.text.adding")
            : (firstRun?.submit ?? t("agents.sources.text.submit"))}
        </Button>
        {firstRun?.otherwise}
      </FormBar>
    </form>
  );
}
