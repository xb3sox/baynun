"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";

import { missions } from "../../lib/api";

/** "42 contacts in this segment": who is in it now, not who will be written to. */
export function useAudience(organizationId: string, segmentId: string) {
  const { t } = useTranslation("dashboard");
  const { data } = useQuery({
    ...missions.queries.audience(organizationId, segmentId),
    enabled: segmentId !== "",
  });
  if (!data) return undefined;
  const count = { count: data.count };
  return data.hasMore
    ? t("missions.audienceMany", count)
    : t("missions.audience", count);
}
