"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { ChipsInput } from "@workspace/ui-web/chips-input";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";

import { FieldNote, OptionSelect } from "./flow-fields";
import { useFlowProblemText } from "./flow-problem-text";
import {
  FLOW_KEYWORDS_MAX,
  FLOW_TRIGGER_LABEL_MAX_LENGTH,
  FLOW_TRIGGER_PROBLEMS,
  FLOW_TRIGGER_TYPES,
  parseKeywords,
} from "./flows";

import type { FlowDraft, FlowProblemCode, FlowTrigger } from "./flows";

const ID = "flow-trigger";

/** When the flow starts; shown with the Start step. */
export function FlowTriggerFields({
  draft,
  readOnly,
  problems,
  onChange,
}: {
  draft: FlowDraft;
  readOnly: boolean;
  problems: readonly FlowProblemCode[];
  onChange: (trigger: FlowTrigger) => void;
}) {
  const { t } = useTranslation("dashboard");
  const { trigger } = draft;
  const problemText = useFlowProblemText();
  // Only one start is chosen, so at most one of these is open.
  const code = problems.find((item) => FLOW_TRIGGER_PROBLEMS.has(item));
  const error = code && problemText(code);
  // Kept while another start is tried, so switching back loses nothing.
  const [keywords, setKeywords] = useState(
    trigger.type === "keyword" ? trigger.keywords : [],
  );

  const changeType = (type: string) => {
    if (type === "conversation_start") onChange({ type });
    if (type === "keyword") onChange({ type, keywords });
    if (type === "button") {
      onChange({
        type,
        label:
          trigger.type === "button"
            ? trigger.label
            : draft.name.slice(0, FLOW_TRIGGER_LABEL_MAX_LENGTH),
      });
    }
  };

  return (
    <>
      <OptionSelect
        label={t("agents.flows.editor.triggerLabel")}
        value={trigger.type}
        disabled={readOnly}
        items={FLOW_TRIGGER_TYPES.map((type) => ({
          value: type,
          label: t(`agents.flows.editor.triggers.${type}`),
        }))}
        onChange={changeType}
      />
      {trigger.type === "keyword" && (
        <Field data-invalid={!!error}>
          <FieldLabel htmlFor={`${ID}-keywords`}>
            {t("agents.flows.editor.keywordsLabel")}
          </FieldLabel>
          <ChipsInput
            id={`${ID}-keywords`}
            value={trigger.keywords}
            disabled={readOnly}
            maxItems={FLOW_KEYWORDS_MAX}
            isInvalid={!!error}
            describedBy={`${ID}-keywords-note`}
            removeLabel={(word) =>
              t("agents.flows.editor.removeKeyword", { word })
            }
            onChange={(chips) => {
              const next = parseKeywords(chips.join("\n"));
              setKeywords(next);
              onChange({ type: "keyword", keywords: next });
            }}
          />
          <FieldNote
            id={`${ID}-keywords-note`}
            error={error}
            hint={t("agents.flows.editor.keywordsHint")}
          />
        </Field>
      )}
      {trigger.type === "button" && (
        <Field data-invalid={!!error}>
          <FieldLabel htmlFor={`${ID}-button`}>
            {t("agents.flows.editor.buttonLabel")}
          </FieldLabel>
          <Input
            id={`${ID}-button`}
            dir="auto"
            maxLength={FLOW_TRIGGER_LABEL_MAX_LENGTH}
            value={trigger.label}
            readOnly={readOnly}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? `${ID}-button-note` : undefined}
            onChange={(event) =>
              onChange({ type: "button", label: event.target.value })
            }
          />
          <FieldNote id={`${ID}-button-note`} error={error} />
        </Field>
      )}
    </>
  );
}
