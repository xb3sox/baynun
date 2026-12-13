"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { inbox } from "../lib/api";
import { languageName } from "../lib/translation";
import { useErrorMessage } from "../lib/use-inbox-mutations";

const OFF = "off";

/**
 * Auto-translate (issue #516): admins switch it on for the workspace (every
 * translation is billed AI usage); each member then picks the language they
 * read and reply in. Hidden without a live model provider.
 */
export function TranslationSettings({
  organizationId,
  canManage,
}: {
  organizationId: string;
  canManage: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const message = useErrorMessage();
  const switchId = useId();
  const settingsQuery = useQuery(inbox.queries.translation(organizationId));
  const settings = settingsQuery.data;
  const key = inbox.key(organizationId);

  const refresh = () =>
    Promise.all(
      ["translation", "messages"].map((part) =>
        queryClient.invalidateQueries({ queryKey: [...key, part] }),
      ),
    );
  const onError = (error: Error) =>
    toast.add({ title: message(error), type: "error" });

  const setEnabled = useMutation({
    ...inbox.mutations.setTranslationEnabled,
    onSuccess: async ({ enabled }) => {
      await refresh();
      toast.add({
        title: t(
          enabled
            ? "inbox.translation.turnedOn"
            : "inbox.translation.turnedOff",
        ),
        type: "success",
      });
    },
    onError,
  });
  const setLanguage = useMutation({
    ...inbox.mutations.setTranslationLanguage,
    onSuccess: refresh,
    onError,
  });

  if (!settings?.available || (!settings.enabled && !canManage)) return null;

  const enabled = setEnabled.isPending
    ? setEnabled.variables.enabled
    : settings.enabled;
  const language = setLanguage.isPending
    ? setLanguage.variables.language
    : settings.language;
  const items = [
    { value: OFF, label: t("inbox.translation.off") },
    ...settings.languages.map((code) => ({
      value: code,
      label: languageName(code, i18n.language),
    })),
  ];

  return (
    <div className="flex flex-col gap-2 px-1">
      {canManage ? (
        <div className="flex items-center gap-2">
          <Switch
            id={switchId}
            size="sm"
            checked={enabled}
            disabled={setEnabled.isPending}
            onCheckedChange={(next) =>
              setEnabled.mutate({ organizationId, enabled: next })
            }
          />
          <Label htmlFor={switchId} className="text-sm font-normal">
            {t("inbox.translation.workspaceToggle")}
          </Label>
        </div>
      ) : null}
      {enabled ? (
        <Select
          items={items}
          value={language ?? OFF}
          disabled={setLanguage.isPending}
          onValueChange={(next) => {
            const code =
              settings.languages.find((option) => option === next) ?? null;
            if (code === language) return;
            setLanguage.mutate({ organizationId, language: code });
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-full"
            aria-label={t("inbox.translation.languageLabel")}
          >
            <Icons.Languages aria-hidden className="size-4" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
