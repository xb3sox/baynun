"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { ComboboxSelect } from "@workspace/ui-web/combobox";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { OptionRows } from "@workspace/ui-web/option-rows";
import { toast } from "@workspace/ui-web/toast";

import { useUnsavedSection } from "~/modules/common/forms/unsaved";
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { FieldsSkeleton } from "~/modules/common/states/skeletons";

import {
  COUNTRY_ACCESS_MODES,
  countryAccessSettingSchema,
  countryName,
  countryOptions,
} from "../lib/country-access";

import type { CountryAccessSetting } from "../lib/country-access";

const countryAccessQuerySchema = z.object({
  agent: z.object({ countryAccess: countryAccessSettingSchema }),
});

const EVERYONE: CountryAccessSetting = { mode: "off", countries: [] };

/** Own key: other views fill the shared ["agent", …] cache without this field. */
const countryAccessKey = (orgId: string, agentId: string) => [
  "agent-country-access",
  orgId,
  agentId,
];

/** Who may chat, by the customer's country (issue #515). */
export function CountryAccessCard({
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
    queryKey: countryAccessKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await fetch(`/api/organizations/${orgId}/agents/${agentId}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load agent (${res.status})`);
      return (
        countryAccessQuerySchema.parse(await res.json()).agent.countryAccess ??
        EVERYONE
      );
    },
  });

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle id="country-access-title">
          {t("agents.countryAccess.title")}
        </SettingsCardTitle>
      </SettingsCardHeader>
      {query.isPending ? (
        <FieldsSkeleton fields={1} tall />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("agents.countryAccess.loadError")}
          retryLabel={t("agents.retry")}
          onRetry={() => query.refetch()}
        />
      ) : canEdit ? (
        <CountryAccessEditor
          orgId={orgId}
          agentId={agentId}
          saved={query.data}
          onInvalid={onInvalid}
        />
      ) : (
        <ReadOnlyRule rule={query.data} />
      )}
    </SettingsCard>
  );
}

/** The same rule for a member, in words. */
function ReadOnlyRule({ rule }: { rule: CountryAccessSetting }) {
  const { t, i18n } = useTranslation("dashboard");
  const names = rule.countries.map((code) => countryName(code, i18n.language));
  return (
    <div className="text-muted-foreground text-sm">
      <p>{t(`agents.countryAccess.modes.${rule.mode}`)}</p>
      {rule.mode !== "off" && (
        <p>
          {new Intl.ListFormat(i18n.language, { type: "unit" }).format(names)}
        </p>
      )}
    </div>
  );
}

function CountryAccessEditor({
  orgId,
  agentId,
  saved,
  onInvalid,
}: {
  orgId: string;
  agentId: string;
  saved: CountryAccessSetting;
  onInvalid: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState<CountryAccessSetting | null>(null);
  const [isEmptyShown, setIsEmptyShown] = useState(false);
  const { mode, countries } = edited ?? saved;
  const isEmpty = mode !== "off" && countries.length === 0;
  const isDirty =
    mode !== saved.mode ||
    // With everyone the list means nothing.
    (mode !== "off" && countries.join() !== saved.countries.join());

  const mutation = useMutation({
    mutationFn: async (countryAccess: CountryAccessSetting) => {
      const res = await fetch(`/api/organizations/${orgId}/agents/${agentId}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ countryAccess }),
      });
      if (!res.ok) throw new Error(`Failed to save (${res.status})`);
      return countryAccess;
    },
    onSuccess: (countryAccess) => {
      queryClient.setQueryData(countryAccessKey(orgId, agentId), countryAccess);
      setEdited(null);
      toast.add({ title: t("agents.countryAccess.saved"), type: "success" });
    },
    onError: () => {
      toast.add({ title: t("agents.countryAccess.saveError"), type: "error" });
    },
  });

  const change = (next: Partial<CountryAccessSetting>) => {
    setEdited({ mode, countries, ...next });
    setIsEmptyShown(false);
  };

  useUnsavedSection("countries", {
    isDirty,
    save: async () => {
      if (isEmpty) {
        setIsEmptyShown(true);
        onInvalid();
        requestAnimationFrame(() =>
          document.getElementById("country-access-list")?.focus(),
        );
        return false;
      }
      // Everyone clears the list: a blocked country must not come back later
      // as an allowed one.
      await mutation.mutateAsync({
        mode,
        countries: mode === "off" ? [] : countries,
      });
      return true;
    },
    reset: () => {
      setEdited(null);
      setIsEmptyShown(false);
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <OptionRows
        labelledBy="country-access-title"
        value={mode}
        onChange={(next) => change({ mode: next })}
        options={COUNTRY_ACCESS_MODES.map((option) => ({
          value: option,
          label: t(`agents.countryAccess.modes.${option}`),
        }))}
      />
      {mode !== "off" && (
        <Field data-invalid={isEmptyShown}>
          <FieldLabel htmlFor="country-access-list">
            {t("agents.countryAccess.countriesLabel")}
          </FieldLabel>
          {countries.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {countries.map((code) => (
                <CountryChip
                  key={code}
                  name={countryName(code, i18n.language)}
                  onRemove={() => {
                    change({
                      countries: countries.filter((other) => other !== code),
                    });
                    // The button that was pressed is gone.
                    document.getElementById("country-access-list")?.focus();
                  }}
                />
              ))}
            </ul>
          )}
          {/* Picked ones leave the list for the chips above, so the list can
              stay open for the next one and nothing is named twice. */}
          <ComboboxSelect
            id="country-access-list"
            multiple
            value={[]}
            onChange={(picked) =>
              change({ countries: [...new Set([...countries, ...picked])] })
            }
            options={countryOptions(i18n.language).filter(
              ({ value }) => !countries.includes(value),
            )}
            placeholder={t("agents.countryAccess.add")}
            searchLabel={t("agents.countryAccess.search")}
            emptyText={t("agents.countryAccess.none")}
            isInvalid={isEmptyShown}
            describedBy="country-access-hint"
            className="w-full"
          />
          {isEmptyShown ? (
            <FieldError id="country-access-hint">
              {t("agents.countryAccess.empty")}
            </FieldError>
          ) : (
            <p
              id="country-access-hint"
              className="text-muted-foreground text-sm"
            >
              {t("agents.countryAccess.unknownHint")}
            </p>
          )}
        </Field>
      )}
    </div>
  );
}

function CountryChip({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <li className="bg-muted flex h-8 items-center gap-0.5 rounded-md ps-2.5 text-sm max-md:h-11">
      {name}
      <button
        type="button"
        aria-label={t("agents.countryAccess.remove", { country: name })}
        onClick={onRemove}
        className="text-muted-foreground hover:text-foreground focus-visible:outline-ring flex h-full w-8 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:w-11"
      >
        <Icons.X aria-hidden className="size-3.5" />
      </button>
    </li>
  );
}
