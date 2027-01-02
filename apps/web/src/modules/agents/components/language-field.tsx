"use client";

import { useTranslation } from "@workspace/i18n";
import { FieldDescription } from "@workspace/ui-web/field";
import { Segmented } from "@workspace/ui-web/segmented";

import { AGENT_LANGUAGES } from "../lib/create-flow";

import type { AgentLanguage } from "../lib/create-flow";

/** The language the agent answers in (independent of the dashboard locale). */
export function LanguageField({
  idPrefix,
  value,
  onChange,
  label,
  hint,
}: {
  idPrefix: string;
  value: AgentLanguage;
  onChange: (value: AgentLanguage) => void;
  label?: string;
  hint?: string;
}) {
  const { t } = useTranslation("dashboard");
  const name = label ?? t("agents.create.language.label");

  return (
    <div className="flex flex-col items-start gap-2">
      {/* The choice below carries the same name for screen readers. */}
      <span aria-hidden className="text-sm font-medium">
        {name}
      </span>
      <Segmented
        label={name}
        name={`${idPrefix}-language`}
        value={value}
        onChange={onChange}
        options={AGENT_LANGUAGES.map((language) => ({
          value: language,
          label: (
            <span lang={language}>
              {t(`agents.create.language.${language}`)}
            </span>
          ),
        }))}
      />
      <FieldDescription>
        {hint ?? t("agents.create.language.hint")}
      </FieldDescription>
    </div>
  );
}
