"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { useUnsavedSection } from "~/modules/common/forms/unsaved";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { agentModelsQuery, answeringModel } from "../lib/agent-models";
import { agents } from "../lib/api";
import { toApiError } from "../lib/api-error";
import { useAgentWorkspace } from "./use-agent-workspace";
import { useApiErrorText } from "./use-api-error-text";

import type { AgentDetail } from "../lib/api";
import type { AgentLanguage } from "../lib/create-flow";
import type { AgentReplyStyle } from "../lib/flow-agent";

interface AgentSettings {
  name: string;
  language: AgentLanguage;
  systemPrompt: string;
  replyStyle: AgentReplyStyle;
  refusalPhrase: string;
  modelName: string;
}

const FIELDS = [
  "name",
  "language",
  "systemPrompt",
  "replyStyle",
  "refusalPhrase",
  "modelName",
] as const satisfies readonly (keyof AgentSettings)[];
type FieldName = (typeof FIELDS)[number];
type Edits = Partial<AgentSettings>;

/** Reach customers when saved; the rest waits in a new version. */
const AT_ONCE: ReadonlySet<FieldName> = new Set(["name", "language"] as const);

/** Fields the server never takes empty, in page order. */
const REQUIRED = ["name", "systemPrompt", "refusalPhrase"] as const;
type Errors = Partial<Record<(typeof REQUIRED)[number], string>>;

/**
 * The form of the "General" page. It keeps only what the person changed, over
 * what is stored: a rename that lands meanwhile shows up, and is not sent
 * back. All of it is one request.
 */
export function useAgentSettings(detail: AgentDetail) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const agentId = detail.agent.id;
  const { openTest } = useAgentWorkspace();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const modelsQuery = useQuery(agentModelsQuery(orgId));
  const [edits, setEdits] = useState<Edits>({});
  const [errors, setErrors] = useState<Errors>({});
  const isSaving = useRef(false);

  const version = detail.latestVersion;
  const stored: AgentSettings = {
    name: detail.agent.name,
    language: detail.language ?? (i18n.language === "ar" ? "ar" : "en"),
    systemPrompt: version?.systemPrompt ?? "",
    replyStyle: version?.replyStyle ?? "mirror",
    refusalPhrase: version?.refusalPhrase ?? "",
    modelName: version?.modelName ?? "",
  };
  // The model that answers for the stored one: the plan's default when the
  // stored one is no longer offered.
  const answering = modelsQuery.data
    ? answeringModel(stored.modelName, modelsQuery.data)
    : { model: "", replaced: false };
  const values: AgentSettings = {
    ...stored,
    modelName: answering.model,
    ...edits,
  };
  const changed = pick(
    edits,
    (field) => edits[field]?.trim() !== stored[field].trim(),
  );
  const isDirty = Object.keys(changed).length > 0;

  const change = <Name extends FieldName>(
    name: Name,
    value: AgentSettings[Name],
  ) => {
    setEdits((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: undefined }));
  };

  const validate = (): boolean => {
    const messages = {
      name: t("agents.create.start.nameError"),
      systemPrompt: t("agents.settingsPage.instructionsEmpty"),
      refusalPhrase: t("agents.settingsPage.fallbackEmpty"),
    };
    const empty = REQUIRED.filter((name) => changed[name]?.trim() === "");
    setErrors(Object.fromEntries(empty.map((name) => [name, messages[name]])));
    if (empty[0])
      document.getElementById(`agent-settings-${empty[0]}`)?.focus();
    return empty.length === 0;
  };

  const save = async (): Promise<boolean> => {
    // Enter and the bar's button can both ask.
    if (isSaving.current || !validate()) return false;
    isSaving.current = true;
    const waiting = Object.keys(pick(changed, (field) => !AT_ONCE.has(field)));
    const isNewVersion = waiting.length > 0;
    try {
      const res = await api.organizations[":id"].agents[":agentId"].$patch({
        param: { id: orgId, agentId },
        json: {
          ...changed,
          name: changed.name?.trim(),
          systemPrompt: changed.systemPrompt?.trim(),
          refusalPhrase: changed.refusalPhrase?.trim(),
          // A new version also stores the model that really answers (#1168).
          modelName:
            changed.modelName ??
            (isNewVersion && answering.replaced ? answering.model : undefined),
        },
      });
      if (!res.ok) throw await toApiError(res);
      const saved = await res.json();
      // Shown from the answer: a language switch also writes new defaults.
      queryClient.setQueryData(
        agents.queries.detail(orgId, agentId).queryKey,
        (old) =>
          old && {
            ...old,
            agent: saved.agent ?? old.agent,
            latestVersion: saved.version ?? old.latestVersion,
            // The header offers to publish them at once.
            changedFields: saved.version
              ? [
                  ...new Set([
                    ...old.changedFields,
                    // Only a language switch: it rewrote the instructions.
                    ...(isNewVersion ? waiting : ["systemPrompt"]),
                  ]),
                ]
              : old.changedFields,
            language: changed.language ?? old.language,
          },
      );
      // What was typed while it saved stays.
      setEdits((current) =>
        pick(current, (field) => current[field] !== edits[field]),
      );
      void queryClient.invalidateQueries({
        queryKey: ["agent", orgId, agentId],
      });
      // The Behaviour page reads the instructions and the starter questions.
      void queryClient.invalidateQueries({
        queryKey: ["agent-behaviour", orgId, agentId],
      });
      void queryClient.invalidateQueries({ queryKey: ["agents", orgId] });
      toast.add(
        saved.version
          ? {
              title: t("agents.settingsPage.savedDraft"),
              type: "success",
              actionProps: {
                children: t("agents.dock.testIt"),
                onClick: openTest,
              },
            }
          : { title: t("agents.create.settings.saved"), type: "success" },
      );
      return true;
    } catch (error) {
      // What was typed stays, and so does the bar with its Save.
      toast.add({ title: errorText(error), type: "error" });
      return false;
    } finally {
      isSaving.current = false;
    }
  };

  // Some go live at once, some wait for Publish. With both, or a language
  // switch (it does both), the bar says only that they are unsaved.
  const waits = FIELDS.filter(
    (field) => field in changed && !AT_ONCE.has(field),
  );
  const isMixed = !!changed.language || (waits.length > 0 && !!changed.name);

  useUnsavedSection("agent", {
    isDirty,
    message: isMixed
      ? undefined
      : waits.length > 0
        ? t("agents.settingsPage.unsavedDraft")
        : t("agents.settingsPage.unsavedLive"),
    save,
    reset: () => {
      setEdits({});
      setErrors({});
    },
  });

  return {
    values,
    change,
    errors,
    save,
    isDirty,
    models: {
      catalog: modelsQuery.data,
      hasError: modelsQuery.isError,
      retry: () => modelsQuery.refetch(),
      useAnswering:
        edits.modelName === undefined
          ? () => change("modelName", answering.model)
          : undefined,
    },
  };
}

/** The edits that pass the test. */
function pick(edits: Edits, test: (field: FieldName) => boolean): Edits {
  const kept = { ...edits };
  for (const field of FIELDS) {
    if (!(field in edits) || !test(field)) delete kept[field];
  }
  return kept;
}
