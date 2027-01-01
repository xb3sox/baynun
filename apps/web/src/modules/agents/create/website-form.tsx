"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";

import { normalizeWebsiteUrl } from "../lib/create-flow";
import { StepActions } from "./step-actions";

interface WebsiteFormProps {
  readonly initial: string;
  readonly isReading: boolean;
  readonly onSubmit: (url: string) => void;
  /** The way on without a website, beside the button. */
  readonly otherwise: React.ReactNode;
}

/** Another try at the website, with the address that did not work kept. */
export function WebsiteForm({
  initial,
  isReading,
  onSubmit,
  otherwise,
}: WebsiteFormProps) {
  const { t } = useTranslation("dashboard");
  const [website, setWebsite] = useState(initial);
  const [error, setError] = useState<"empty" | "invalid" | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <form
      method="post"
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (isReading) return;
        const check = normalizeWebsiteUrl(website);
        if (!check.ok) {
          setError(check.reason);
          inputRef.current?.focus();
          return;
        }
        onSubmit(check.url);
      }}
    >
      <Field data-invalid={!!error}>
        <FieldLabel htmlFor="agent-website">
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
          className="rtl:text-end"
          placeholder={t("agents.create.knowledge.urlPlaceholder")}
          value={website}
          aria-invalid={!!error}
          aria-describedby={
            error ? "agent-website-error" : "agent-website-hint"
          }
          onChange={(event) => {
            setWebsite(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <FieldError id="agent-website-error">
            {t(`agents.create.knowledge.urlError.${error}`)}
          </FieldError>
        ) : (
          <FieldDescription id="agent-website-hint">
            {t("agents.create.knowledge.urlHint")}
          </FieldDescription>
        )}
      </Field>
      <StepActions className="max-sm:*:flex-1">
        <Button type="submit" disabled={isReading}>
          {isReading && <Spinner aria-hidden />}
          {isReading
            ? t("agents.create.knowledge.reading")
            : t("agents.create.knowledge.read")}
        </Button>
        {otherwise}
      </StepActions>
    </form>
  );
}
