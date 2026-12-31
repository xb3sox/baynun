"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";

import { addInlineSource, sourcesKey } from "../lib/knowledge-api";
import {
  PACK_VALUE_MAX_CHARS,
  RAMADAN_EID_PACK,
  emptyPackValues,
  fillAnswer,
  fillSeasonPack,
  hasSeasonPack,
} from "../lib/season-pack";
import { FORM, FormFailure, FormSubmit, useAddedToast } from "./knowledge-form";
import { addTextSourceKey } from "./knowledge-text-tab";

import type { AgentLanguage } from "../lib/create-flow";
import type { PackValues } from "../lib/season-pack";

/**
 * The Ramadan and Eid pack: the owner fills the dates and cutoffs, then adds
 * it as one Q&A source the agent cites by the pack's name.
 */
export function SeasonPackTab({
  orgId,
  agentId,
  language,
  uiLanguage,
  sources,
  onAdded,
  onTest,
}: {
  orgId: string;
  agentId: string;
  /** The agent's language: the pack's questions and answers. */
  language: AgentLanguage;
  /** The dashboard's language: the field labels. */
  uiLanguage: AgentLanguage;
  /** The agent's sources: the pack is not offered again once added. */
  sources: readonly { name: string; type: string }[] | undefined;
  onAdded?: () => void;
  /** Offers "Test it" once the pack is added. */
  onTest?: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const addedToast = useAddedToast(onTest);
  const pack = RAMADAN_EID_PACK;
  const [values, setValues] = useState<PackValues>(() => emptyPackValues(pack));
  const [missing, setMissing] = useState<string[]>([]);
  const [tooLong, setTooLong] = useState(false);
  const [addedHere, setAddedHere] = useState(false);
  const added = addedHere || hasSeasonPack(pack, sources);
  const formRef = useRef<HTMLFormElement>(null);

  const add = useMutation({
    // Same key as a pasted text: the wizard holds the step while it runs.
    mutationKey: addTextSourceKey(orgId, agentId),
    mutationFn: (source: { name: string; content: string }) =>
      addInlineSource(orgId, agentId, {
        name: source.name,
        type: "qa",
        contentType: "application/x-qa+json",
        content: source.content,
      }),
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      setAddedHere(true);
      addedToast(t("agents.create.pack.added"));
      // First, so the sheet is on its way out before the list has the pack.
      onAdded?.();
      await queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
    },
  });

  const submit = () => {
    const result = fillSeasonPack(pack, language, values);
    setTooLong(!result.ok && result.reason === "tooLong");
    if (!result.ok) {
      if (result.reason !== "missing") return;
      setMissing(result.missing);
      const first = result.missing[0];
      if (first) {
        formRef.current
          ?.querySelector<HTMLInputElement>(`#season-pack-${first}`)
          ?.focus();
      }
      return;
    }
    setMissing([]);
    add.mutate({ name: result.name, content: result.content });
  };

  return (
    <form
      ref={formRef}
      noValidate
      className={FORM}
      onSubmit={(event) => {
        event.preventDefault();
        if (!add.isPending && !added) submit();
      }}
    >
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">{pack.name[uiLanguage]}</p>
        <p className="text-muted-foreground text-sm">
          {t("agents.create.pack.description")}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {pack.placeholders.map((placeholder) => {
          const id = `season-pack-${placeholder.key}`;
          const isMissing = missing.includes(placeholder.key);
          return (
            // Side by side, two boxes line up also when one label needs two lines.
            <Field
              key={placeholder.key}
              data-invalid={isMissing}
              className="sm:row-span-2 sm:grid sm:grid-rows-subgrid"
            >
              <FieldLabel htmlFor={id} className="sm:self-end">
                {placeholder.label[uiLanguage]}
              </FieldLabel>
              <div className="flex flex-col gap-2">
                <Input
                  id={id}
                  name={placeholder.key}
                  dir={
                    values[placeholder.key]
                      ? "auto"
                      : language === "ar"
                        ? "rtl"
                        : "ltr"
                  }
                  lang={language}
                  autoComplete="off"
                  maxLength={PACK_VALUE_MAX_CHARS}
                  disabled={added}
                  placeholder={placeholder.example[language]}
                  value={values[placeholder.key] ?? ""}
                  aria-invalid={isMissing}
                  aria-describedby={isMissing ? `${id}-error` : undefined}
                  onChange={(event) => {
                    const value = event.target.value;
                    setValues((current) => ({
                      ...current,
                      [placeholder.key]: value,
                    }));
                    if (isMissing) {
                      setMissing((current) =>
                        current.filter((key) => key !== placeholder.key),
                      );
                    }
                  }}
                />
                {isMissing && (
                  <FieldError id={`${id}-error`}>
                    {t("agents.create.pack.fieldRequired")}
                  </FieldError>
                )}
              </div>
            </Field>
          );
        })}
      </div>

      <Disclosure label={t("agents.create.pack.preview")} className="border-y">
        <ul
          lang={language}
          dir={language === "ar" ? "rtl" : "ltr"}
          className="flex flex-col gap-3 text-sm"
        >
          {pack.pairs[language].map((pair) => (
            <li key={pair.question} className="flex flex-col gap-0.5">
              <span className="font-medium">{pair.question}</span>
              <span className="text-muted-foreground">
                {fillAnswer(pair.answer, values, (key) => {
                  const label = pack.placeholders.find((p) => p.key === key)
                    ?.label[language];
                  return `[${label ?? key}]`;
                })}
              </span>
            </li>
          ))}
        </ul>
      </Disclosure>

      {missing.length > 0 && (
        <p className="text-destructive text-sm">
          {t("agents.create.pack.missing")}
        </p>
      )}

      {tooLong && (
        <p role="alert" className="text-destructive text-sm">
          {t("agents.create.pack.tooLong")}
        </p>
      )}

      {add.isError && (
        <FormFailure title={t("agents.create.pack.failed")} error={add.error} />
      )}

      <div role="status" aria-live="polite">
        {added && (
          <p className="text-success flex items-center gap-2 text-sm font-medium">
            <Icons.CircleCheck className="size-4" aria-hidden />
            {t("agents.create.pack.addedBody", { name: pack.name[language] })}
          </p>
        )}
      </div>

      {!added && (
        <FormSubmit isPending={add.isPending}>
          {add.isPending
            ? t("agents.create.pack.adding")
            : t("agents.create.pack.submit")}
        </FormSubmit>
      )}
    </form>
  );
}
