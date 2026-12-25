"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Avatar, AvatarImage } from "@workspace/ui-web/avatar";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { textOn } from "../../../../widget/src/color";
import {
  badgeEntitlementSchema,
  brandingSchema,
  buildBrandingPatch,
  canHidePoweredBy,
  isHexColor,
  toAppearanceDraft,
  WIDGET_POSITIONS,
  WIDGET_THEMES,
} from "./appearance";

import type { AppearanceDraft, BrandingPatch } from "./appearance";

const appearanceQuerySchema = z.object({
  agent: z.object({ branding: brandingSchema }),
});

/**
 * Widget colour, light or dark theme, corner and logo, saved to `agent.branding`. Own query key:
 * the shared ["agent", …] cache is filled by views whose schemas drop
 * `branding`.
 */
export function AppearanceCard({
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
    queryKey: ["agent-appearance", orgId, agentId],
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await api.organizations[":id"].agents[":agentId"].$get({
        param: { id: orgId, agentId },
      });
      if (!res.ok) throw new Error(`Failed to load agent (${res.status})`);
      return toAppearanceDraft(
        appearanceQuerySchema.parse(await res.json()).agent.branding,
      );
    },
  });
  // Plan check for hiding the badge; the API enforces it too. Until it loads
  // (or if it fails) the badge stays on.
  const entitlements = useQuery({
    queryKey: ["billing-entitlements", orgId],
    enabled: !!orgId,
    queryFn: async () => {
      const res = await fetch(
        `/api/billing/entitlements?referenceId=${encodeURIComponent(orgId)}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error(`Failed to load plan (${res.status})`);
      return badgeEntitlementSchema.parse(await res.json());
    },
  });

  if (query.isPending) return <Skeleton className="h-64 w-full" />;
  if (query.isError) {
    return (
      <LoadErrorRow
        title={t("agents.appearance.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <AppearanceEditor
      key={JSON.stringify(query.data)}
      orgId={orgId}
      agentId={agentId}
      saved={query.data}
      canEdit={canEdit}
      canHideBadge={canHidePoweredBy(entitlements.data)}
    />
  );
}

function AppearanceEditor({
  orgId,
  agentId,
  saved,
  canEdit,
  canHideBadge,
}: {
  orgId: string;
  agentId: string;
  saved: AppearanceDraft;
  canEdit: boolean;
  canHideBadge: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<AppearanceDraft>(saved);
  const [error, setError] = useState<"color" | "logo" | null>(null);

  const mutation = useMutation({
    mutationFn: async (branding: BrandingPatch) => {
      const res = await api.organizations[":id"].agents[":agentId"].$patch({
        param: { id: orgId, agentId },
        json: { branding },
      });
      if (!res.ok) throw new Error(`Failed to save (${res.status})`);
    },
    onSuccess: async () => {
      toast.add({ title: t("agents.appearance.saved"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: ["agent-appearance", orgId, agentId],
      });
    },
    onError: () => {
      toast.add({ title: t("agents.appearance.saveError"), type: "error" });
    },
  });

  const previewColor = isHexColor(draft.primaryColor)
    ? draft.primaryColor
    : saved.primaryColor;
  const previewLogo = /^https?:\/\//i.test(draft.avatarUrl.trim())
    ? draft.avatarUrl.trim()
    : "";

  return (
    <Card>
      <CardHeader className="gap-1 space-y-0 p-4 sm:p-5">
        <h3 className="font-heading font-semibold">
          {t("agents.appearance.title")}
        </h3>
        <CardDescription>{t("agents.appearance.description")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 px-4 pb-4 sm:px-5 sm:pb-5 lg:grid-cols-2">
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (mutation.isPending) return;
            const result = buildBrandingPatch(saved, draft);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setError(null);
            if (Object.keys(result.patch).length === 0) return;
            mutation.mutate(result.patch);
          }}
        >
          <fieldset disabled={!canEdit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="appearance-color">
                {t("agents.appearance.colorLabel")}
              </Label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label={t("agents.appearance.colorPicker")}
                  value={previewColor}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      primaryColor: event.target.value,
                    }))
                  }
                  className="border-input focus-visible:outline-ring size-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
                />
                <Input
                  id="appearance-color"
                  dir="ltr"
                  value={draft.primaryColor}
                  maxLength={7}
                  aria-invalid={error === "color" || undefined}
                  aria-describedby={
                    error === "color" ? "appearance-color-error" : undefined
                  }
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      primaryColor: event.target.value,
                    }))
                  }
                  className="max-w-32 font-mono"
                />
              </div>
              {error === "color" && (
                <p
                  id="appearance-color-error"
                  role="alert"
                  className="text-destructive text-sm"
                >
                  {t("agents.appearance.colorError")}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <span id="appearance-theme" className="text-sm font-medium">
                {t("agents.appearance.themeLabel")}
              </span>
              <RadioGroup
                aria-labelledby="appearance-theme"
                aria-describedby="appearance-theme-hint"
                value={draft.theme}
                onValueChange={(value) => {
                  const theme = WIDGET_THEMES.find((item) => item === value);
                  if (theme) setDraft((prev) => ({ ...prev, theme }));
                }}
              >
                {WIDGET_THEMES.map((theme) => (
                  <div key={theme} className="flex items-center gap-2">
                    <RadioGroupItem
                      id={`appearance-theme-${theme}`}
                      value={theme}
                    />
                    <Label htmlFor={`appearance-theme-${theme}`}>
                      {t(`agents.appearance.themes.${theme}`)}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
              <p
                id="appearance-theme-hint"
                className="text-muted-foreground text-xs"
              >
                {t("agents.appearance.themeHint")}
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <span id="appearance-position" className="text-sm font-medium">
                {t("agents.appearance.positionLabel")}
              </span>
              <RadioGroup
                aria-labelledby="appearance-position"
                value={draft.position}
                onValueChange={(value) => {
                  const position = WIDGET_POSITIONS.find((p) => p === value);
                  if (position) setDraft((prev) => ({ ...prev, position }));
                }}
              >
                {WIDGET_POSITIONS.map((position) => (
                  <div key={position} className="flex items-center gap-2">
                    <RadioGroupItem
                      id={`appearance-${position}`}
                      value={position}
                    />
                    <Label htmlFor={`appearance-${position}`}>
                      {t(`agents.appearance.positions.${position}`)}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
              <p className="text-muted-foreground text-xs">
                {t("agents.appearance.positionHint")}
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="appearance-logo">
                {t("agents.appearance.logoLabel")}
              </Label>
              <Input
                id="appearance-logo"
                dir="ltr"
                type="url"
                inputMode="url"
                placeholder="https://"
                value={draft.avatarUrl}
                aria-invalid={error === "logo" || undefined}
                aria-describedby={
                  error === "logo"
                    ? "appearance-logo-error"
                    : "appearance-logo-hint"
                }
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    avatarUrl: event.target.value,
                  }))
                }
              />
              {error === "logo" ? (
                <p
                  id="appearance-logo-error"
                  role="alert"
                  className="text-destructive text-sm"
                >
                  {t("agents.appearance.logoError")}
                </p>
              ) : (
                <p
                  id="appearance-logo-hint"
                  className="text-muted-foreground text-xs"
                >
                  {t("agents.appearance.logoHint")}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="appearance-badge">
                  {t("agents.appearance.badgeLabel")}
                </Label>
                <Switch
                  id="appearance-badge"
                  // Without the plan the widget shows it whatever is saved.
                  checked={draft.showPoweredBy || !canHideBadge}
                  disabled={!canEdit || !canHideBadge}
                  aria-describedby="appearance-badge-hint"
                  onCheckedChange={(showPoweredBy) =>
                    setDraft((prev) => ({ ...prev, showPoweredBy }))
                  }
                />
              </div>
              <p
                id="appearance-badge-hint"
                className="text-muted-foreground text-xs"
              >
                {canHideBadge
                  ? t("agents.appearance.badgeHint")
                  : t("agents.appearance.badgeLocked")}
              </p>
            </div>
          </fieldset>
          {canEdit ? (
            <Button
              type="submit"
              className="w-fit"
              disabled={mutation.isPending}
            >
              {mutation.isPending && <Spinner aria-hidden />}
              {mutation.isPending
                ? t("agents.appearance.saving")
                : t("agents.appearance.save")}
            </Button>
          ) : (
            <p className="text-muted-foreground text-xs">
              {t("agents.appearance.readOnly")}
            </p>
          )}
        </form>

        <WidgetPreview
          color={previewColor}
          position={draft.position}
          logo={previewLogo}
        />
      </CardContent>
    </Card>
  );
}

/** A static sketch of the widget on an English page (it mirrors in Arabic). */
function WidgetPreview({
  color,
  position,
  logo,
}: {
  color: string;
  position: AppearanceDraft["position"];
  logo: string;
}) {
  const { t } = useTranslation("dashboard");
  const onColor = textOn(color);
  const align = position === "bottom-left" ? "items-start" : "items-end";
  return (
    <figure className="flex flex-col gap-2">
      <div
        dir="ltr"
        aria-hidden="true"
        className={`bg-muted/50 flex min-h-64 flex-col justify-end gap-3 rounded-lg border p-4 ${align}`}
      >
        <div className="bg-card w-48 overflow-hidden rounded-xl border shadow-sm">
          <div
            className="flex items-center gap-2 px-3 py-2"
            style={{ background: color, color: onColor }}
          >
            {logo && (
              <Avatar size="sm" className="bg-card">
                <AvatarImage src={logo} alt="" referrerPolicy="no-referrer" />
              </Avatar>
            )}
            <span className="text-xs font-semibold">
              {t("agents.appearance.previewTitle")}
            </span>
          </div>
          <div className="flex flex-col gap-1.5 p-3">
            <span className="bg-muted h-2 w-3/4 rounded" />
            <span className="bg-muted h-2 w-1/2 rounded" />
          </div>
        </div>
        <span
          className="flex size-12 items-center justify-center rounded-full shadow-md"
          style={{ background: color, color: onColor }}
        >
          <Icons.MessageCircle className="size-5" />
        </span>
      </div>
      <figcaption className="text-muted-foreground text-xs">
        {t("agents.appearance.previewCaption")}
      </figcaption>
    </figure>
  );
}
