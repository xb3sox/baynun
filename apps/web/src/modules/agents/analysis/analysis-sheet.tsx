"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { FieldError } from "@workspace/ui-web/field";

import { EditSheet } from "../behaviour/edit-sheet";
import { useBehaviourErrorText } from "../behaviour/use-behaviour-error-text";
import { useSaveBehaviour } from "../behaviour/use-save-behaviour";
import {
  ANALYSIS_FIELD_NAME_MAX,
  buildAnalysisPatch,
  toAnalysisDraft,
} from "./analysis";
import { AnalysisFields } from "./analysis-fields";
import { AnalysisRules } from "./analysis-rules";

import type {
  AnalysisDraft,
  AnalysisPatchResult,
  SavedAnalysisSettings,
} from "./analysis";
import type { RuleLabel } from "./analysis-rules";

const ID = "behaviour-analysis";
type DraftError = Extract<AnalysisPatchResult, { ok: false }>;
const RULE_ERRORS: ReadonlySet<DraftError["error"]> = new Set<
  DraftError["error"]
>(["ruleField", "ruleValue", "ruleAction"]);

/** The details to collect and the rules on them: one form, one Save. */
export function AnalysisSheet({
  open,
  onClose,
  orgId,
  agentId,
  saved,
  labels,
  part,
}: {
  open: boolean;
  onClose: () => void;
  orgId: string;
  agentId: string;
  saved: SavedAnalysisSettings | null;
  /** Missing until loaded: a rule's labels are kept until then. */
  labels: readonly RuleLabel[] | undefined;
  /** What the row that opened it is about. */
  part: "fields" | "rules";
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useBehaviourErrorText();
  const [draft, setDraft] = useState<AnalysisDraft>(() =>
    toAnalysisDraft(saved),
  );
  const [error, setError] = useState<DraftError | null>(null);
  const rules = useRef<HTMLDivElement>(null);
  const mutation = useSaveBehaviour({ orgId, agentId });
  const result = buildAnalysisPatch(
    saved,
    draft,
    labels ? new Set(labels.map((label) => label.id)) : null,
  );

  useEffect(() => {
    if (part === "rules") rules.current?.scrollIntoView();
  }, [part]);

  const update = (patch: Partial<AnalysisDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const isRuleError = !!error && RULE_ERRORS.has(error.error);
  const fault = error ? (
    <FieldError id={`${ID}-error`}>
      {t(`agents.behaviour.analysis.errors.${error.error}`, {
        number: error.index + 1,
        max: ANALYSIS_FIELD_NAME_MAX,
      })}
    </FieldError>
  ) : null;

  return (
    <EditSheet
      open={open}
      onClose={onClose}
      size="lg"
      title={t("agents.behaviour.analysis.sheetTitle")}
      description={t("agents.behaviour.analysis.description")}
      isDirty={!result.ok || result.patch !== null}
      isPending={mutation.isPending}
      error={mutation.error ? errorText(mutation.error) : null}
      onSubmit={() => {
        if (!result.ok) {
          setError(result);
          const kind = RULE_ERRORS.has(result.error) ? "rule" : "field";
          document.getElementById(`${ID}-${kind}-${result.index}`)?.focus();
        } else if (result.patch) {
          mutation.mutate(
            { analysisSettings: result.patch },
            { onSuccess: onClose },
          );
        } else onClose();
      }}
    >
      <AnalysisFields
        id={ID}
        fields={draft.fields}
        invalidIndex={error && !isRuleError ? error.index : null}
        fault={isRuleError ? null : fault}
        onChange={(fields) => update({ fields })}
      />
      <div ref={rules} className="border-bs pt-5">
        <AnalysisRules
          id={ID}
          rules={draft.rules}
          fields={draft.fields}
          labels={labels}
          invalidIndex={error && isRuleError ? error.index : null}
          fault={isRuleError ? fault : null}
          onChange={(next) => update({ rules: next })}
        />
      </div>
    </EditSheet>
  );
}
