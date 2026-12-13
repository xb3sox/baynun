"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@workspace/ui-web/card";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import {
  COUNTRY_ACCESS_MODES,
  countryAccessSettingSchema,
  countryName,
  parseCountryCodes,
} from "../lib/country-access";

import type {
  CountryAccessMode,
  CountryAccessSetting,
} from "../lib/country-access";

const countryAccessQuerySchema = z.object({
  agent: z.object({ countryAccess: countryAccessSettingSchema }),
});

/**
 * Who may chat, by visitor country (issue #515). Own query key: the shared
 * ["agent", …] cache is filled by views whose schemas drop `countryAccess`.
 */
export function CountryAccessCard({
  orgId,
  agentId,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: ["agent-country-access", orgId, agentId],
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await fetch(`/api/organizations/${orgId}/agents/${agentId}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load agent (${res.status})`);
      return (
        countryAccessQuerySchema.parse(await res.json()).agent.countryAccess ??
        null
      );
    },
  });

  if (query.isPending) return <Skeleton className="h-64 w-full" />;
  if (query.isError) {
    return (
      <LoadErrorRow
        title={t("agents.deploy.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <CountryAccessEditor
      key={JSON.stringify(query.data)}
      orgId={orgId}
      agentId={agentId}
      saved={query.data}
      canEdit={canEdit}
    />
  );
}

function CountryAccessEditor({
  orgId,
  agentId,
  saved,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: CountryAccessSetting | null;
  canEdit: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const id = useId();
  const [mode, setMode] = useState<CountryAccessMode>(saved?.mode ?? "off");
  const [text, setText] = useState((saved?.countries ?? []).join(", "));
  const { codes, invalid } = parseCountryCodes(text);
  // Off keeps the list unused (and its field disabled): nothing to fix.
  const problem =
    mode === "off"
      ? null
      : invalid.length > 0
        ? t("agents.countryAccess.invalid", { codes: invalid.join(", ") })
        : codes.length === 0
          ? t("agents.countryAccess.empty")
          : null;

  const mutation = useMutation({
    mutationFn: async (countryAccess: CountryAccessSetting) => {
      const res = await fetch(`/api/organizations/${orgId}/agents/${agentId}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ countryAccess }),
      });
      if (!res.ok) throw new Error(`Failed to save (${res.status})`);
    },
    onSuccess: async () => {
      toast.add({ title: t("agents.countryAccess.saved"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: ["agent-country-access", orgId, agentId],
      });
    },
    onError: () => {
      toast.add({ title: t("agents.countryAccess.saveError"), type: "error" });
    },
  });

  const countriesId = `${id}-countries`;
  const hintId = `${id}-hint`;
  const problemId = `${id}-problem`;

  return (
    <Card>
      <CardHeader className="gap-1 space-y-0 p-4 sm:p-5">
        <h3 className="font-heading font-semibold">
          {t("agents.countryAccess.title")}
        </h3>
        <CardDescription>
          {t("agents.countryAccess.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4 sm:px-5 sm:pb-5">
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!problem && !mutation.isPending) {
              mutation.mutate({ mode, countries: codes });
            }
          }}
        >
          <fieldset disabled={!canEdit} className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">
              {t("agents.countryAccess.modeLegend")}
            </legend>
            <RadioGroup
              value={mode}
              onValueChange={(next) => {
                const match = COUNTRY_ACCESS_MODES.find((m) => m === next);
                if (match) setMode(match);
              }}
              className="flex flex-col gap-2"
            >
              {COUNTRY_ACCESS_MODES.map((option) => (
                <div key={option} className="flex items-center gap-2">
                  <RadioGroupItem
                    id={`${id}-${option}`}
                    value={option}
                    disabled={!canEdit}
                  />
                  <Label htmlFor={`${id}-${option}`}>
                    {t(`agents.countryAccess.modes.${option}`)}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>
          <div className="flex flex-col gap-2">
            <Label htmlFor={countriesId}>
              {t("agents.countryAccess.countriesLabel")}
            </Label>
            <Input
              id={countriesId}
              dir="ltr"
              value={text}
              placeholder="SA, AE, KW"
              autoComplete="off"
              spellCheck={false}
              disabled={!canEdit || mode === "off"}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `${hintId} ${problemId}` : hintId}
              onChange={(event) => setText(event.target.value)}
            />
            <p id={hintId} className="text-muted-foreground text-xs">
              {t("agents.countryAccess.countriesHint")}
            </p>
            {codes.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {codes.map((code) => (
                  <li key={code}>
                    <Badge variant="secondary">
                      {countryName(code, i18n.language)}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            {problem && (
              <p
                id={problemId}
                role="alert"
                className="text-destructive text-sm"
              >
                {problem}
              </p>
            )}
          </div>
          <p className="text-muted-foreground text-xs">
            {t("agents.countryAccess.unknownHint")}
          </p>
          {canEdit && (
            <Button
              type="submit"
              className="w-fit"
              disabled={mutation.isPending || !!problem}
            >
              {mutation.isPending && <Spinner aria-hidden />}
              {mutation.isPending
                ? t("agents.countryAccess.saving")
                : t("agents.countryAccess.save")}
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
