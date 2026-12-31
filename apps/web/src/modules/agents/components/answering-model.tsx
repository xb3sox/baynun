"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";

import { agentModelsQuery, answeringModel } from "../lib/agent-models";

/** The model that answers for the stored one (#1168). */
export function AnsweringModel({
  orgId,
  stored,
}: {
  orgId: string;
  stored: string | null | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const { data, isError } = useQuery(agentModelsQuery(orgId));
  if (isError && !data) {
    return t("agents.create.settings.model.loadError");
  }
  // Never the stored name while loading: it may be a retired model.
  return (
    <bdi translate="no">{data ? answeringModel(stored, data).model : "…"}</bdi>
  );
}
