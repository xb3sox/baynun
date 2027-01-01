"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { StatusRow } from "@workspace/ui-web/status-row";

import { normalizeWebsiteUrl } from "../lib/create-flow";
import { findDuplicateWebsite, isolate } from "../lib/knowledge";
import { FORM, FormBar, FormSubmit } from "./knowledge-form";

import type { useWebsiteReader } from "../hooks/use-website-reader";
import type { KnowledgeSource } from "../lib/knowledge-api";

type Reader = ReturnType<typeof useWebsiteReader>;

/** Reads a public website with the same crawler the create flow uses. */
export function KnowledgeWebsiteTab({
  sources,
  reader,
  onTest,
}: {
  sources: readonly KnowledgeSource[];
  reader: Reader;
  /** Offers "Test it" once the pages are read. */
  onTest: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const [value, setValue] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const { crawl } = reader;
  const isBusy = crawl.status === "queued" || crawl.status === "reading";
  const isDone = crawl.status === "done";
  const host = reader.url ? isolate(new URL(reader.url).hostname) : "";

  const check = normalizeWebsiteUrl(value);
  /** The same address after a failure: it is in the list already. */
  const isAgain =
    crawl.status === "failed" && check.ok && check.url === reader.url;

  const submit = () => {
    if (!check.ok) {
      setFieldError(t(`agents.sources.website.urlError.${check.reason}`));
      return;
    }
    // The crawl API adds a new source every time, so the same site twice
    // would be two copies of the same pages.
    if (!isAgain && findDuplicateWebsite(sources, check.url)) {
      setFieldError(
        t("agents.sources.website.duplicate", {
          host: isolate(check.hostname),
        }),
      );
      return;
    }
    setFieldError(null);
    void reader.read(check.url);
  };

  return (
    <form
      noValidate
      className={FORM}
      onSubmit={(event) => {
        event.preventDefault();
        if (!isBusy && !isDone) submit();
      }}
    >
      {/* A finished reading leaves one question: test it, or add another? */}
      {!isDone && (
        <Field data-invalid={!!fieldError}>
          <FieldLabel htmlFor="source-website">
            {t("agents.sources.website.label")}
          </FieldLabel>
          <Input
            id="source-website"
            name="website"
            type="text"
            inputMode="url"
            autoComplete="url"
            autoCapitalize="none"
            spellCheck={false}
            dir="ltr"
            disabled={isBusy}
            placeholder={t("agents.sources.website.placeholder")}
            value={value}
            aria-invalid={!!fieldError}
            aria-describedby={
              fieldError ? "source-website-error" : "source-website-hint"
            }
            onChange={(event) => {
              setValue(event.target.value);
              if (fieldError) setFieldError(null);
            }}
          />
          {fieldError ? (
            <FieldError id="source-website-error">{fieldError}</FieldError>
          ) : (
            <FieldDescription id="source-website-hint">
              {t("agents.sources.website.hint")}
            </FieldDescription>
          )}
        </Field>
      )}

      <div role="status" className="empty:hidden">
        {isBusy && (
          <StatusRow
            state="busy"
            className="py-0"
            description={
              crawl.status === "reading" && crawl.slow
                ? t("agents.sources.website.slowBody")
                : t("agents.sources.website.readingBody")
            }
          >
            {t("agents.sources.website.reading", { host })}
          </StatusRow>
        )}
        {crawl.status === "done" && (
          <StatusRow
            state="done"
            className="py-0"
            description={
              crawl.skippedCount > 0
                ? t("agents.sources.website.skipped", {
                    count: crawl.skippedCount,
                  })
                : t("agents.sources.website.doneBody")
            }
          >
            {t("agents.sources.website.done", {
              host,
              pages: crawl.pagesCount,
            })}
          </StatusRow>
        )}
        {crawl.status === "failed" && (
          <StatusRow state="failed" className="py-0" description={crawl.reason}>
            {t("agents.sources.website.failed", { host })}
          </StatusRow>
        )}
      </div>

      {isDone ? (
        <FormBar>
          <Button type="button" onClick={onTest}>
            {t("agents.dock.testIt")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              reader.reset();
              setValue("");
            }}
          >
            {t("agents.sources.website.another")}
          </Button>
        </FormBar>
      ) : isBusy ? null : (
        <FormSubmit isPending={false}>
          {isAgain ? (
            <Icons.RotateCcw aria-hidden />
          ) : (
            <Icons.Globe2 aria-hidden />
          )}
          {isAgain
            ? t("agents.sources.website.retry")
            : t("agents.sources.website.submit")}
        </FormSubmit>
      )}
    </form>
  );
}
