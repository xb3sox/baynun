"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Label } from "@workspace/ui-web/label";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { useUnsavedSection } from "~/modules/common/forms/unsaved";
import {
  SettingsCard,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { FieldsSkeleton } from "~/modules/common/states/skeletons";

import {
  DEFAULT_PRE_CHAT_SETTING,
  hasEnabledField,
  PRE_CHAT_KEYS,
  preChatSettingSchema,
} from "../lib/pre-chat";

import type { PreChatKey, PreChatSetting } from "../lib/pre-chat";

type Fields = PreChatSetting["fields"];

const preChatQuerySchema = z.object({
  agent: z.object({ preChatForm: preChatSettingSchema }),
});

/** Own key: other views fill the shared ["agent", …] cache without this field. */
const preChatKey = (orgId: string, agentId: string) => [
  "agent-pre-chat",
  orgId,
  agentId,
];

/** What customers are asked for before their first message (#56). */
export function PreChatFormCard({
  orgId,
  agentId,
  canEdit,
  onInvalid,
}: {
  orgId: string;
  agentId: string;
  canEdit: boolean;
  onInvalid: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: preChatKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await api.organizations[":id"].agents[":agentId"].$get({
        param: { id: orgId, agentId },
      });
      if (!res.ok) throw new Error(`Failed to load agent (${res.status})`);
      return (
        preChatQuerySchema.parse(await res.json()).agent.preChatForm ?? null
      );
    },
  });

  if (query.data !== undefined && canEdit) {
    return (
      <PreChatFormEditor
        orgId={orgId}
        agentId={agentId}
        saved={query.data ?? DEFAULT_PRE_CHAT_SETTING}
        onInvalid={onInvalid}
      />
    );
  }
  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("agents.preChat.title")}</SettingsCardTitle>
      </SettingsCardHeader>
      {query.isPending ? (
        <FieldsSkeleton fields={1} />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("agents.preChat.loadError")}
          retryLabel={t("agents.retry")}
          onRetry={() => query.refetch()}
        />
      ) : (
        <ReadOnlyFields setting={query.data} />
      )}
    </SettingsCard>
  );
}

/** The same setting for a member, in words. */
function ReadOnlyFields({ setting }: { setting: PreChatSetting | null }) {
  const { t } = useTranslation("dashboard");
  const asked = setting?.enabled
    ? PRE_CHAT_KEYS.filter((key) => setting.fields[key].enabled)
    : [];
  return (
    <p className="text-muted-foreground text-sm">
      {asked.length === 0
        ? t("agents.preChat.off")
        : asked
            .map((key) =>
              t(
                setting?.fields[key].required
                  ? "agents.preChat.requiredFor"
                  : "agents.preChat.askedFor",
                { field: t(`agents.preChat.fields.${key}`) },
              ),
            )
            .join(" · ")}
    </p>
  );
}

function PreChatFormEditor({
  orgId,
  agentId,
  saved,
  onInvalid,
}: {
  orgId: string;
  agentId: string;
  saved: PreChatSetting;
  onInvalid: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState<Fields | null>(null);
  const fields = edited ?? saved.fields;
  const isDirty = PRE_CHAT_KEYS.some(
    (key) =>
      fields[key].enabled !== saved.fields[key].enabled ||
      fields[key].required !== saved.fields[key].required,
  );
  const noField = !hasEnabledField({ enabled: true, fields });

  const mutation = useMutation({
    mutationFn: async (preChatForm: PreChatSetting) => {
      const res = await api.organizations[":id"].agents[":agentId"].$patch({
        param: { id: orgId, agentId },
        json: { preChatForm },
      });
      if (!res.ok) throw new Error(`Failed to save (${res.status})`);
      return preChatForm;
    },
    onSuccess: (preChatForm) => {
      queryClient.setQueryData(preChatKey(orgId, agentId), preChatForm);
      setEdited(null);
      toast.add({ title: t("agents.preChat.saved"), type: "success" });
    },
    onError: () => {
      toast.add({ title: t("agents.preChat.saveError"), type: "error" });
    },
  });

  useUnsavedSection("pre-chat", {
    isDirty: isDirty && saved.enabled,
    save: async () => {
      if (noField) {
        onInvalid();
        requestAnimationFrame(() =>
          document.getElementById("prechat-name")?.focus(),
        );
        return false;
      }
      await mutation.mutateAsync({ enabled: true, fields });
      return true;
    },
    reset: () => setEdited(null),
  });

  const setField = (key: PreChatKey, patch: Partial<Fields[PreChatKey]>) => {
    const next = { ...fields[key], ...patch };
    // A field that is not asked for cannot be required.
    if (!next.enabled) next.required = false;
    setEdited({ ...fields, [key]: next });
  };

  return (
    <SettingsCard>
      <div className="flex items-start justify-between gap-6">
        <SettingsCardHeader>
          <SettingsCardTitle id="prechat-title">
            {t("agents.preChat.title")}
          </SettingsCardTitle>
          <SettingsCardDescription id="prechat-description">
            {t("agents.preChat.description")}
          </SettingsCardDescription>
        </SettingsCardHeader>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {mutation.isPending && <Spinner aria-hidden className="size-4" />}
          {/* Saves by itself, from what is stored: not what waits below. */}
          <Switch
            id="prechat-enabled"
            aria-labelledby="prechat-title"
            aria-describedby="prechat-description"
            checked={saved.enabled}
            disabled={mutation.isPending}
            onCheckedChange={(enabled) =>
              mutation.mutate({
                enabled,
                fields: hasEnabledField(saved)
                  ? saved.fields
                  : DEFAULT_PRE_CHAT_SETTING.fields,
              })
            }
          />
        </div>
      </div>
      {saved.enabled && (
        <div className="flex flex-col gap-2">
          <fieldset
            aria-describedby={noField ? "prechat-no-field" : undefined}
            className="min-w-0"
          >
            <legend className="sr-only">
              {t("agents.preChat.fieldsLegend")}
            </legend>
            {PRE_CHAT_KEYS.map((key) => (
              <div
                key={key}
                className="flex min-h-11 items-center justify-between gap-3 border-b last:border-b-0"
              >
                <Label className="flex min-h-11 flex-1 items-center gap-2.5 font-normal">
                  <Checkbox
                    id={`prechat-${key}`}
                    checked={fields[key].enabled}
                    onCheckedChange={(enabled) => setField(key, { enabled })}
                  />
                  {t(`agents.preChat.fields.${key}`)}
                </Label>
                {fields[key].enabled && (
                  <Label className="flex min-h-11 items-center gap-2.5 font-normal">
                    <Checkbox
                      id={`prechat-${key}-required`}
                      // "Email: required": three boxes may not share one name.
                      aria-label={t("agents.preChat.requiredFor", {
                        field: t(`agents.preChat.fields.${key}`),
                      })}
                      checked={fields[key].required}
                      onCheckedChange={(required) =>
                        setField(key, { required })
                      }
                    />
                    <span aria-hidden>{t("agents.preChat.required")}</span>
                  </Label>
                )}
              </div>
            ))}
          </fieldset>
          {noField ? (
            <p
              id="prechat-no-field"
              role="alert"
              className="text-destructive text-sm"
            >
              {t("agents.preChat.noField")}
            </p>
          ) : (
            <p className="text-muted-foreground text-sm">
              {t("agents.preChat.privacyHint")}
            </p>
          )}
        </div>
      )}
    </SettingsCard>
  );
}
