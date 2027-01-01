"use client";

import { useTranslation } from "@workspace/i18n";

import { SetupChoice } from "./setup-field";
import { useAudience } from "./use-audience";

import type { StepProps } from "./step-props";

export function WhoStep({ setup, errorOf, organizationId, paths }: StepProps) {
  const { t } = useTranslation("dashboard");
  const { draft, segments, change } = setup;
  const audience = useAudience(organizationId, draft.segmentId);
  return (
    <>
      <SetupChoice
        field="segmentId"
        label={t("missions.fields.segment")}
        placeholder={t("missions.fields.segmentPlaceholder")}
        choices={segments}
        empty={{
          text: t("missions.fields.noSegments"),
          href: paths.contacts.index,
          linkLabel: t("missions.links.contacts"),
        }}
        value={draft.segmentId}
        onChange={(segmentId) => change({ segmentId }, "segmentId")}
        error={errorOf("segmentId")}
      />
      <div className="flex flex-col gap-1 text-sm">
        {/* Its line is kept while the number is on its way. */}
        {draft.segmentId ? (
          <p role="status" className="min-h-lh">
            {audience}
          </p>
        ) : null}
        <p className="text-muted-foreground text-pretty">
          {t("missions.review.exclusions")}
        </p>
      </div>
    </>
  );
}
