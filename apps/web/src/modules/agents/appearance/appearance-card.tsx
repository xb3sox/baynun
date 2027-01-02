"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";

import { api } from "~/lib/api/client";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone, FieldsSkeleton } from "~/modules/common/states/skeletons";

import {
  appearanceKey,
  badgeEntitlementSchema,
  brandingSchema,
  canHidePoweredBy,
  isHexColor,
  toAppearanceDraft,
} from "./appearance";
import { APPEARANCE_COLUMNS, AppearanceEditor } from "./appearance-editor";
import { usePreviewPage, WidgetPreview } from "./widget-preview";

import type { SavedAppearance } from "./appearance";
import type { AppearanceCardProps } from "./appearance-editor";

const appearanceQuerySchema = z.object({
  agent: z.object({ branding: brandingSchema }),
});

/** How the widget looks, saved to `agent.branding`, beside a picture of it. */
export function AppearanceCard(props: AppearanceCardProps) {
  const { orgId, agentId, agentName, questions, canEdit } = props;
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: appearanceKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: async (): Promise<SavedAppearance> => {
      const res = await api.organizations[":id"].agents[":agentId"].$get({
        param: { id: orgId, agentId },
      });
      if (!res.ok) throw new Error(`Failed to load agent (${res.status})`);
      const { branding } = appearanceQuerySchema.parse(await res.json()).agent;
      return {
        draft: toAppearanceDraft(branding),
        hasOwnColor: isHexColor(branding?.primaryColor ?? ""),
      };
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

  if (query.isPending) return <AppearanceSkeleton />;
  if (query.isError) {
    return (
      <LoadErrorRow
        title={t("agents.appearance.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  const canHideBadge = canHidePoweredBy(entitlements.data);
  if (canEdit) {
    return (
      <AppearanceEditor
        {...props}
        saved={query.data}
        canHideBadge={canHideBadge}
        isPlanKnown={!entitlements.isPending}
      />
    );
  }
  const { draft, hasOwnColor } = query.data;
  return (
    <div className="flex max-w-103 flex-col gap-4">
      <p className="text-muted-foreground text-sm">
        {t("agents.appearance.readOnly")}
      </p>
      <PreviewWithLogo
        color={hasOwnColor ? draft.primaryColor : null}
        theme={draft.theme}
        position={draft.position}
        logo={draft.avatarUrl}
        showBadge={draft.showPoweredBy || !canHideBadge}
        agentName={agentName}
        questions={questions}
      />
    </div>
  );
}

function AppearanceSkeleton() {
  return (
    <div aria-hidden className={APPEARANCE_COLUMNS}>
      <FieldsSkeleton fields={4} />
      <Bone className="h-140 w-full rounded-xl max-lg:order-first max-lg:h-75" />
    </div>
  );
}

/** A picture that does not load is left out, as the widget does. */
function PreviewWithLogo(
  props: Omit<
    React.ComponentProps<typeof WidgetPreview>,
    "onLogoError" | "page" | "onPageChange"
  >,
) {
  const [page, setPage] = usePreviewPage();
  const [broken, setBroken] = useState("");
  return (
    <WidgetPreview
      {...props}
      page={page}
      onPageChange={setPage}
      logo={props.logo === broken ? "" : props.logo}
      onLogoError={() => setBroken(props.logo)}
    />
  );
}
