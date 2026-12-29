"use client";

import { useQuery } from "@tanstack/react-query";

import { agentModelsQuery, answeringModel } from "../lib/agent-models";

/** The model that answers for the stored one (#1168). */
export function AnsweringModel({
  orgId,
  stored,
}: {
  orgId: string;
  stored: string | null | undefined;
}) {
  const { data } = useQuery(agentModelsQuery(orgId));
  // Never the stored name while loading: it may be a retired model.
  return (
    <bdi translate="no">{data ? answeringModel(stored, data).model : "…"}</bdi>
  );
}
