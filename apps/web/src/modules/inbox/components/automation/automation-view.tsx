"use client";

import { useSearchParams } from "next/navigation";
import { parseAsStringLiteral, useQueryState } from "nuqs";

import { useTranslation } from "@workspace/i18n";
import { TabsContent } from "@workspace/ui-web/tabs";

import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { HeaderSkeleton } from "~/modules/common/states/skeletons";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { LoadingStatus } from "~/modules/organization/members/loading-status";
import { TwoFactorBlockNotice } from "~/modules/organization/settings/edit-two-factor-policy";
import {
  SectionTabs,
  SectionTabsSkeleton,
} from "~/modules/organization/settings/section-tabs";

import { MacrosPanel, MacrosSkeleton } from "./macros-panel";
import { RulesPanel, RulesSkeleton } from "./rules-panel";
import { AUTOMATION_TABS, automationTabOf } from "./tabs";

/** Each section has its own address, so a link or Back leads to it. */
const tabParser = parseAsStringLiteral(AUTOMATION_TABS)
  .withDefault("rules")
  .withOptions({ history: "push" });

/**
 * Settings → Automation (issue #479): admins and owners create rules that
 * the worker runs on inbox events, and macros staff run from a thread or the
 * command palette.
 */
export function AutomationView({
  isBlocked = false,
}: {
  /** The API refuses them until they turn on two-factor. */
  isBlocked?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const [tab, setTab] = useQueryState("tab", tabParser);

  if (!activeOrganization) return <AutomationLoading />;

  return (
    <>
      <SettingsHeading
        title={t("automation.title")}
        description={t("automation.description")}
      />
      {isBlocked ? (
        <TwoFactorBlockNotice organizationId={activeOrganization.id} />
      ) : (
        <SectionTabs
          tabs={AUTOMATION_TABS.map((id) => ({
            id,
            label: t(`automation.tabs.${id}`),
          }))}
          value={tab}
          onChange={(next) => void setTab(next)}
          label={t("automation.title")}
        >
          <TabsContent value="rules">
            <RulesPanel organizationId={activeOrganization.id} />
          </TabsContent>
          <TabsContent value="macros">
            <MacrosPanel organizationId={activeOrganization.id} />
          </TabsContent>
        </SectionTabs>
      )}
    </>
  );
}

/** The page while it loads, in the shape of the tab its address names. */
export function AutomationLoading() {
  const { t } = useTranslation("dashboard");
  const tab = automationTabOf(useSearchParams().get("tab"));
  return (
    <LoadingStatus>
      <div className="mb-2">
        <HeaderSkeleton />
      </div>
      <SectionTabsSkeleton
        labels={AUTOMATION_TABS.map((id) => t(`automation.tabs.${id}`))}
      />
      {tab === "rules" ? <RulesSkeleton /> : <MacrosSkeleton />}
    </LoadingStatus>
  );
}
