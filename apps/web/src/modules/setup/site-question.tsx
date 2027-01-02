"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";

import { StepHeading } from "../agents/create/step-heading";
import { normalizeWebsiteUrl } from "../agents/lib/create-flow";

interface SiteQuestionProps {
  readonly initial: string;
  readonly headingRef: React.Ref<HTMLHeadingElement>;
  /** They have no workspace: some came for one that is there already. */
  readonly isNewBusiness: boolean;
  /** Every keystroke, for the picture beside the form. */
  readonly onType: (address: string) => void;
  readonly onAnswer: (answer: {
    readonly address: string;
    readonly site: string | null;
  }) => void;
}

/** The first question. It only checks the address: nothing is sent yet. */
export function SiteQuestion({
  initial,
  headingRef,
  isNewBusiness,
  onType,
  onAnswer,
}: SiteQuestionProps) {
  const { t } = useTranslation("dashboard");
  const [address, setAddress] = useState(initial);
  const [error, setError] = useState<"empty" | "invalid" | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // On a phone the keyboard would cover the page before it is read.
  useEffect(() => {
    if (window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
  }, []);

  return (
    <form
      method="post"
      noValidate
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        const check = normalizeWebsiteUrl(address);
        if (!check.ok) {
          setError(check.reason);
          inputRef.current?.focus();
          return;
        }
        onAnswer({ address: address.trim(), site: check.url });
      }}
    >
      <StepHeading
        ref={headingRef}
        title={t("setup.site.title")}
        description={t("setup.site.description")}
      />
      <Field data-invalid={!!error}>
        {/* The heading above asks for it already. */}
        <FieldLabel htmlFor="agent-website" className="sr-only">
          {t("agents.create.knowledge.urlLabel")}
        </FieldLabel>
        <Input
          ref={inputRef}
          id="agent-website"
          name="website"
          type="url"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          dir="ltr"
          // The letters run left to right; the line starts where the page does.
          className="h-11 rtl:text-end"
          placeholder={t("agents.create.knowledge.urlPlaceholder")}
          value={address}
          aria-invalid={!!error}
          aria-describedby={error ? "agent-website-error" : undefined}
          onChange={(event) => {
            setAddress(event.target.value);
            onType(event.target.value);
            setError(null);
          }}
        />
        {error && (
          <FieldError id="agent-website-error">
            {t(`agents.create.knowledge.urlError.${error}`)}
          </FieldError>
        )}
      </Field>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit">{t("setup.site.continue")}</Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => onAnswer({ address, site: null })}
        >
          {t("setup.site.none")}
        </Button>
      </div>
      {isNewBusiness && (
        <p className="text-muted-foreground text-sm text-pretty">
          {t("setup.site.joinTeam")}
        </p>
      )}
    </form>
  );
}
