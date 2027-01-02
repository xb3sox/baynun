"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Segmented } from "@workspace/ui-web/segmented";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { useUnsavedSection } from "~/modules/common/forms/unsaved";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import {
  appearanceKey,
  buildBrandingPatch,
  cornerOnPage,
  isHexColor,
  WIDGET_POSITIONS,
  WIDGET_THEMES,
} from "./appearance";
import { usePreviewPage, WidgetPreview } from "./widget-preview";

import type {
  AppearanceDraft,
  BrandingPatch,
  SavedAppearance,
} from "./appearance";

export interface AppearanceCardProps {
  readonly orgId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly questions: readonly string[];
  readonly canEdit: boolean;
  /** Plans are for owners and admins. */
  readonly isAdmin: boolean;
  /** Shows this tab: a Save pressed on another one found a problem here. */
  readonly onInvalid: () => void;
}

export const APPEARANCE_COLUMNS =
  "flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:items-start";

/**
 * Above the controls on a phone, small, and in view while they change it:
 * under the bar and the agent's own tabs, which stay in view too.
 */
const PREVIEW_COLUMN =
  "min-w-0 lg:sticky lg:top-[calc(var(--shell-top,0px)+1.5rem)] max-lg:bg-background max-lg:order-first max-lg:z-10 max-lg:-mx-1 max-lg:px-1 max-lg:py-2 max-lg:top-(--shell-top,0px) max-md:top-[calc(var(--shell-top,0px)+2.75rem)] [@media(max-width:1023px)_and_(min-height:780px)]:sticky";

/** The controls beside the picture they change. */
export function AppearanceEditor({
  orgId,
  agentId,
  agentName,
  questions,
  saved: { draft: saved, hasOwnColor },
  isAdmin,
  canHideBadge,
  isPlanKnown,
  onInvalid,
}: AppearanceCardProps & {
  saved: SavedAppearance;
  canHideBadge: boolean;
  isPlanKnown: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const queryClient = useQueryClient();
  const [edits, setEdits] = useState<Partial<AppearanceDraft>>({});
  const [error, setError] = useState<"color" | "logo" | null>(null);
  const [hiddenLogo, setHiddenLogo] = useState("");
  // Shared with the corner below, which is named as this page shows it.
  const [page, setPage] = usePreviewPage();
  const draft: AppearanceDraft = { ...saved, ...edits };
  const result = buildBrandingPatch(saved, draft);
  const isDirty = !result.ok || Object.keys(result.patch).length > 0;

  const change = (patch: Partial<AppearanceDraft>) => {
    setEdits((current) => ({ ...current, ...patch }));
    setError(null);
  };

  const mutation = useMutation({
    mutationFn: async (branding: BrandingPatch) => {
      const res = await api.organizations[":id"].agents[":agentId"].$patch({
        param: { id: orgId, agentId },
        json: { branding },
      });
      if (!res.ok) throw new Error(`Failed to save (${res.status})`);
      return branding;
    },
    onSuccess: (branding) => {
      queryClient.setQueryData<SavedAppearance>(
        appearanceKey(orgId, agentId),
        (old) =>
          old && {
            draft: {
              ...old.draft,
              ...branding,
              avatarUrl:
                branding.avatarUrl === undefined
                  ? old.draft.avatarUrl
                  : (branding.avatarUrl ?? ""),
            },
            hasOwnColor: old.hasOwnColor || !!branding.primaryColor,
          },
      );
      toast.add({ title: t("agents.appearance.saved"), type: "success" });
    },
    onError: () => {
      toast.add({ title: t("agents.appearance.saveError"), type: "error" });
    },
  });

  const save = async () => {
    if (!result.ok) {
      setError(result.error);
      onInvalid();
      requestAnimationFrame(() =>
        document.getElementById(`appearance-${result.error}`)?.focus(),
      );
      return false;
    }
    await mutation.mutateAsync(result.patch);
    setEdits({});
    return true;
  };
  useUnsavedSection("appearance", {
    isDirty,
    save,
    reset: () => {
      setEdits({});
      setError(null);
    },
  });

  const color = draft.primaryColor.trim();
  const previewColor = isHexColor(color) ? color : saved.primaryColor;
  const isOwnColor =
    hasOwnColor ||
    previewColor.toLowerCase() !== saved.primaryColor.toLowerCase();
  const logo = draft.avatarUrl.trim();
  const isLogo = /^https?:\/\/[^/]+\S*$/i.test(logo);
  const isLogoHidden = isLogo && logo === hiddenLogo;
  // Without the plan the widget shows it whatever is saved.
  const isBadgeLocked = isPlanKnown && !canHideBadge;

  return (
    <div className={APPEARANCE_COLUMNS}>
      <form
        method="post"
        noValidate
        className="flex min-w-0 flex-col gap-6 lg:max-w-140 max-lg:[&_input]:scroll-mt-128"
        onSubmit={(event) => {
          event.preventDefault();
          // A failed save shows its own message.
          if (isDirty && !mutation.isPending) save().catch(() => undefined);
        }}
      >
        <p className="text-muted-foreground text-sm">
          {t("agents.deploy.appliesHint")}
        </p>
        <Field data-invalid={error === "color"}>
          <FieldLabel htmlFor="appearance-color">
            {t("agents.appearance.colorLabel")}
          </FieldLabel>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={t("agents.appearance.colorPicker")}
              value={previewColor}
              onChange={(event) => change({ primaryColor: event.target.value })}
              className="border-input focus-visible:outline-ring size-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:size-11"
            />
            <Input
              id="appearance-color"
              dir="ltr"
              value={draft.primaryColor}
              maxLength={7}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={error === "color" || undefined}
              aria-describedby={
                error === "color" ? "appearance-color-error" : undefined
              }
              onChange={(event) => change({ primaryColor: event.target.value })}
              className="max-w-32 font-mono"
            />
          </div>
          {error === "color" && (
            <FieldError id="appearance-color-error">
              {t("agents.appearance.colorError")}
            </FieldError>
          )}
        </Field>
        <Choice
          label={t("agents.appearance.themeLabel")}
          value={draft.theme}
          onChange={(theme) => change({ theme })}
          options={WIDGET_THEMES.map((theme) => ({
            value: theme,
            label: t(`agents.appearance.themes.${theme}`),
          }))}
        />
        <Choice
          label={t("agents.appearance.positionLabel")}
          hint={t(`agents.appearance.cornerHint.${page}`)}
          value={cornerOnPage(draft.position, page)}
          onChange={(corner) =>
            change({ position: cornerOnPage(corner, page) })
          }
          options={WIDGET_POSITIONS.map((position) => ({
            value: position,
            label: t(`agents.appearance.positions.${position}`),
          }))}
        />
        <Field data-invalid={error === "logo"}>
          <FieldLabel htmlFor="appearance-logo">
            {t("agents.appearance.logoLabel")}
          </FieldLabel>
          <Input
            id="appearance-logo"
            dir="ltr"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://"
            value={draft.avatarUrl}
            aria-invalid={error === "logo" || undefined}
            aria-describedby="appearance-logo-hint"
            onChange={(event) => change({ avatarUrl: event.target.value })}
          />
          {error === "logo" ? (
            <FieldError id="appearance-logo-hint">
              {t("agents.appearance.logoError")}
            </FieldError>
          ) : (
            <FieldDescription id="appearance-logo-hint">
              {/* Our own pages load pictures from few places, a customer's
                  site from any: not shown here does not mean a wrong link. */}
              {t(
                isLogoHidden
                  ? "agents.appearance.logoNotShown"
                  : "agents.appearance.logoHint",
              )}
            </FieldDescription>
          )}
        </Field>
        <SettingRow
          label={t("agents.appearance.badgeLabel")}
          htmlFor={isBadgeLocked ? undefined : "appearance-badge"}
          descriptionId="appearance-badge-hint"
          className="border-t"
          description={
            isBadgeLocked && (
              <>
                {t("agents.appearance.badgeLocked")}{" "}
                {isAdmin && (
                  <Link
                    href={
                      pathsConfig.dashboard.organization(
                        activeOrganization?.slug ?? "",
                      ).settings.billing
                    }
                    className="text-foreground focus-visible:outline-ring rounded-sm font-medium whitespace-nowrap underline underline-offset-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
                  >
                    {t("agents.appearance.plans")}
                  </Link>
                )}
              </>
            )
          }
        >
          {mutation.isPending &&
            mutation.variables.showPoweredBy !== undefined && (
              <Spinner aria-hidden className="size-4" />
            )}
          {isBadgeLocked ? (
            <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
              <Icons.Lock aria-hidden className="size-4" />
              {t("agents.appearance.badgeAlways")}
            </span>
          ) : (
            // Saves by itself, like every switch.
            <Switch
              id="appearance-badge"
              checked={saved.showPoweredBy || !canHideBadge}
              disabled={!canHideBadge || mutation.isPending}
              onCheckedChange={(showPoweredBy) =>
                mutation.mutate({ showPoweredBy })
              }
            />
          )}
        </SettingRow>
      </form>
      <div className={PREVIEW_COLUMN}>
        <WidgetPreview
          page={page}
          onPageChange={setPage}
          color={isOwnColor ? previewColor : null}
          theme={draft.theme}
          position={draft.position}
          logo={isLogo && !isLogoHidden ? logo : ""}
          onLogoError={() => setHiddenLogo(logo)}
          showBadge={saved.showPoweredBy || !canHideBadge}
          agentName={agentName}
          questions={questions}
        />
      </div>
    </div>
  );
}

function Choice<T extends string>({
  label,
  hint,
  ...props
}: {
  label: string;
  hint?: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {/* The choice below carries the same name for screen readers. */}
      <span aria-hidden className="text-sm font-medium">
        {label}
      </span>
      <Segmented label={label} {...props} />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </div>
  );
}
