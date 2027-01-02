"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { SettingRow } from "@workspace/ui-web/setting-row";

import { isolate } from "~/modules/common/records/format";
import { inbox } from "~/modules/inbox/lib/api";

import {
  BehaviourSection,
  BehaviourSwitch,
} from "../behaviour/behaviour-section";
import { useSheet } from "../behaviour/use-sheet";
import { withHandoff } from "./analysis";
import { AnalysisSheet } from "./analysis-sheet";

import type { SavedAnalysisSettings } from "./analysis";

const ID = "behaviour-analysis";

/**
 * Conversation analysis (issue #477): the handoff of an upset customer, the
 * values the worker extracts beyond sentiment, intent and topic, and the
 * rules that set priority and labels from them.
 */
export function AfterChatSection({
  orgId,
  agentId,
  saved,
}: {
  orgId: string;
  agentId: string;
  saved: SavedAnalysisSettings | null;
}) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const sheet = useSheet<"fields" | "rules">();
  const labelsQuery = useQuery({
    ...inbox.queries.labels(orgId),
    enabled: !!orgId,
  });
  const labels = labelsQuery.data?.labels;
  const fields = saved?.fields ?? [];
  const rules = saved?.rules ?? [];

  return (
    <BehaviourSection
      id={ID}
      title={t("agents.behaviour.analysis.title")}
      applies="saved"
      className="-mt-3"
    >
      <BehaviourSwitch
        id={`${ID}-handoff`}
        orgId={orgId}
        agentId={agentId}
        label={t("agents.behaviour.analysis.handoff.label")}
        hint={t("agents.behaviour.analysis.handoff.hint")}
        saved={saved?.negativeSentimentHandoff ?? false}
        toPatch={(isOn) => ({
          analysisSettings: withHandoff(
            saved,
            isOn,
            labels ? new Set(labels.map((label) => label.id)) : null,
          ),
        })}
      />
      <SettingRow
        label={t("agents.behaviour.analysis.details")}
        description={
          fields.length > 0 ? (
            <span className="line-clamp-2">
              {fields
                .map((field) => isolate(field.name))
                .join(i18n.dir(i18n.language) === "rtl" ? "، " : ", ")}
            </span>
          ) : (
            t("agents.behaviour.analysis.none")
          )
        }
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={t("agents.behaviour.analysis.editDetails")}
          onClick={() => sheet.show("fields")}
        >
          {t("common:edit")}
        </Button>
      </SettingRow>
      <SettingRow
        label={t("agents.behaviour.analysis.rulesRow")}
        description={rules.length || t("agents.behaviour.analysis.none")}
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={t("agents.behaviour.analysis.editRules")}
          onClick={() => sheet.show("rules")}
        >
          {t("common:edit")}
        </Button>
      </SettingRow>
      {sheet.value ? (
        <AnalysisSheet
          key={sheet.key}
          open={sheet.isOpen}
          onClose={sheet.hide}
          orgId={orgId}
          agentId={agentId}
          saved={saved}
          labels={labels}
          part={sheet.value}
        />
      ) : null}
    </BehaviourSection>
  );
}
