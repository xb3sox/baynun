"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { CopyButton } from "./copy-button";

const GUIDES = [
  "html",
  "wordpress",
  "shopify",
  "salla",
  "zid",
  "webflow",
] as const;
const GENERIC_NOTE_GUIDES = new Set<string>(["salla", "zid"]);
/** The check has its own step on the page, so it is not repeated here. */
const STEPS = ["step1", "step2", "step3"] as const;

/** The code, and where it goes on the site builder that is chosen. */
export function DeployCode({
  snippet,
  host,
  buttonVariant,
}: {
  snippet: string;
  /** The address the code is for, named in the message to a developer. */
  host: string;
  buttonVariant: "default" | "outline";
}) {
  const { t } = useTranslation("dashboard");
  const [guide, setGuide] = useState<(typeof GUIDES)[number] | null>(null);
  const items = GUIDES.map((id) => ({
    value: id,
    label: t(`agents.deploy.guides.${id}.name`),
  }));
  const steps = guide
    ? STEPS.map((step) => t(`agents.deploy.guides.${guide}.${step}`))
    : [];
  const platform = guide ? t(`agents.deploy.guides.${guide}.name`) : "";

  return (
    <>
      <Field>
        <FieldLabel htmlFor="deploy-platform">
          {t("agents.deploy.platform")}
        </FieldLabel>
        <Select
          items={items}
          value={guide}
          onValueChange={(next) => {
            const match = GUIDES.find((id) => id === next);
            if (match) setGuide(match);
          }}
        >
          <SelectTrigger id="deploy-platform" className="w-full max-w-60">
            <SelectValue placeholder={t("agents.deploy.choosePlatform")} />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              // Product names (HTML, WordPress, Salla): not translated.
              <SelectItem key={item.value} value={item.value} translate="no">
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {guide && (
        <>
          <ol className="text-muted-foreground flex list-decimal flex-col gap-1.5 ps-5">
            {steps.map((step) => (
              <li key={step}>
                <StepText text={step} />
              </li>
            ))}
          </ol>
          {GENERIC_NOTE_GUIDES.has(guide) && (
            <p className="text-muted-foreground">
              {t("agents.deploy.genericNote")}
            </p>
          )}
          {/* Lines stay whole: a word cut in two reads as broken code. */}
          <pre
            dir="ltr"
            role="group"
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard scrolls it
            tabIndex={0}
            aria-label={t("agents.deploy.guideSnippetLabel", { platform })}
            className="bg-muted/60 text-foreground focus-visible:outline-ring overflow-x-auto rounded-lg border p-3 text-start font-mono text-xs leading-relaxed whitespace-pre outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
          >
            <code>{snippet}</code>
          </pre>
        </>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {guide && (
          <CopyButton
            text={snippet}
            label={t("agents.deploy.copyGuideSnippet", { platform })}
            variant={buttonVariant}
            size="default"
          />
        )}
        <SendCode
          title={t("setup.live.sendSubject", { host })}
          text={
            guide
              ? t("agents.deploy.sendBody", {
                  host,
                  code: snippet,
                  steps: steps
                    .map((step, index) => `${index + 1}. ${step}`)
                    .join("\n"),
                })
              : t("setup.live.sendBody", { host, code: snippet })
          }
        />
      </div>
    </>
  );
}

/** The tag to search for, in the code font: the owner compares it by eye. */
const TAG = /\u2066?(<\/body>)\u2069?/;

function StepText({ text }: { text: string }) {
  const [before, tag, after] = text.split(TAG);
  return (
    <>
      {before}
      {tag && (
        <bdi dir="ltr">
          <code className="text-foreground font-mono text-[0.8125rem]">
            {tag}
          </code>
        </bdi>
      )}
      {after}
    </>
  );
}

/**
 * For whoever looks after the website: a message ready to be addressed, in
 * the phone's own share menu or a new email.
 */
function SendCode({ title, text }: { title: string; text: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <a
      href={`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`}
      className={buttonVariants({ variant: "outline" })}
      onClick={(event) => {
        if (!("share" in navigator)) return;
        event.preventDefault();
        // Closing the menu without a choice is not a fault.
        navigator.share({ title, text }).catch(() => undefined);
      }}
    >
      <Icons.Send aria-hidden className="rtl:-scale-x-100" />
      {t("agents.deploy.send")}
    </a>
  );
}
