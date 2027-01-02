"use client";

import { useTranslation } from "@workspace/i18n";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { Switch } from "@workspace/ui-web/switch";

import type { EvalRunsOverview } from "../lib/evals-api";

/** The owner's switch: publish only when the newest version passed. */
export function PublishGate({
  overview,
  canChange,
  isOwnerOnly,
  isPending,
  onChange,
}: {
  overview: EvalRunsOverview;
  canChange: boolean;
  isOwnerOnly: boolean;
  isPending: boolean;
  onChange: (blocked: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const version = overview.latestVersion?.versionNumber;
  return (
    <div className="bg-card rounded-xl border px-4">
      <SettingRow
        htmlFor="eval-gate"
        label={t("agents.evals.gate.title")}
        description={
          <>
            {version === undefined ? null : (
              <StatusDot
                tone={overview.latestVersionPassed ? "success" : "neutral"}
                className="max-w-full"
              >
                {t(
                  overview.latestVersionPassed
                    ? "agents.evals.gate.passed"
                    : "agents.evals.gate.notPassed",
                  { version },
                )}
              </StatusDot>
            )}
            {isOwnerOnly ? (
              <span className="block">{t("agents.evals.gate.ownerOnly")}</span>
            ) : null}
          </>
        }
      >
        <Switch
          id="eval-gate"
          checked={overview.blockPublishOnFailedEval}
          disabled={!canChange || isPending}
          onCheckedChange={onChange}
        />
      </SettingRow>
    </div>
  );
}
