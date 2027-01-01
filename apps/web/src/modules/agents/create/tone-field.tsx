"use client";

import { useTranslation } from "@workspace/i18n";
import { AGENT_TONES } from "@workspace/shared/constants";
import { FieldDescription } from "@workspace/ui-web/field";
import { Segmented } from "@workspace/ui-web/segmented";

import type { AgentTone } from "@workspace/shared/constants";

export function ToneField({
  value,
  onChange,
}: {
  readonly value: AgentTone;
  readonly onChange: (value: AgentTone) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex flex-col items-start gap-2">
      <span aria-hidden className="text-sm font-medium">
        {t("agents.create.start.toneLabel")}
      </span>
      <Segmented
        label={t("agents.create.start.toneLabel")}
        name="agent-tone"
        value={value}
        onChange={onChange}
        options={AGENT_TONES.map((tone) => ({
          value: tone,
          label: t(`agents.create.start.tone.${tone}`),
        }))}
      />
      <FieldDescription>
        {t(`agents.create.start.tone.${value}Hint`)}
      </FieldDescription>
    </div>
  );
}
