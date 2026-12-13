"use client";

import { useTranslation } from "@workspace/i18n";
import { FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";

import { AGENT_REPLY_STYLES, isAgentReplyStyle } from "../lib/flow-agent";

import type { AgentReplyStyle } from "../lib/flow-agent";

/** How the agent writes Arabic: Saudi dialect, MSA or the customer's own. */
export function ReplyStyleField({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string;
  value: AgentReplyStyle;
  onChange: (value: AgentReplyStyle) => void;
}) {
  const { t } = useTranslation("dashboard");
  const labelId = `${idPrefix}-reply-style-label`;
  const hintId = `${idPrefix}-reply-style-hint`;

  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="text-sm font-medium">
        {t("agents.create.settings.replyStyle.label")}
      </span>
      <RadioGroup
        aria-labelledby={labelId}
        aria-describedby={hintId}
        value={value}
        onValueChange={(next) => {
          if (isAgentReplyStyle(next)) onChange(next);
        }}
        className="flex flex-wrap gap-2"
      >
        {AGENT_REPLY_STYLES.map((style) => (
          // Same pattern as LanguageField: the wrapping label forwards clicks.
          <FieldLabel
            key={style}
            className="has-data-checked:border-primary has-data-checked:bg-primary/5 flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 py-2"
          >
            <RadioGroupItem
              value={style}
              aria-labelledby={`${idPrefix}-reply-style-${style}-name`}
            />
            <span id={`${idPrefix}-reply-style-${style}-name`}>
              {t(`agents.create.settings.replyStyle.${style}`)}
            </span>
          </FieldLabel>
        ))}
      </RadioGroup>
      <FieldDescription id={hintId}>
        {t("agents.create.settings.replyStyle.hint")}
      </FieldDescription>
    </div>
  );
}
