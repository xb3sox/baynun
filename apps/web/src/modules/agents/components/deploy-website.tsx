"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { Step, StepList } from "@workspace/ui-web/step-list";

import { isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { useMissingAddress } from "../hooks/use-missing-address";
import { websiteSteps } from "../lib/deploy";
import { embedDomain, widgetActivityQuery } from "../lib/widget-activity";
import { DeployAddresses } from "./deploy-addresses";
import { DeployCode } from "./deploy-code";
import { DeployStepsSkeleton } from "./deploy-skeleton";

import type { WidgetActivity } from "../lib/widget-activity";
import type { UseQueryResult } from "@tanstack/react-query";
import type { StepProps } from "@workspace/ui-web/step-list";

/** Address, code, check: the widget is refused on any other address (#1051). */
export function DeployWebsite({
  orgId,
  agentId,
  snippet,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  snippet: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { publishWaiting } = useAgentWorkspace();
  const address = useMissingAddress(orgId, agentId);
  const activity = useQuery(widgetActivityQuery(orgId, agentId));

  // The first load only: a retry keeps the steps, with its own spinner.
  if (isFirstLoad(address.domains) || isFirstLoad(activity)) {
    return <DeployStepsSkeleton />;
  }

  const isSeen = !!(activity.data?.embed ?? activity.data?.lastConversationAt);
  const [allow, code, check] = websiteSteps({
    hasAddress: address.hasAddress,
    isSeen,
  });
  // The page has one filled button: the next thing to do.
  const variantOf = (state: StepProps["state"]) =>
    state === "current" && !publishWaiting ? "default" : "outline";
  const addresses = (
    <DeployAddresses
      orgId={orgId}
      agentId={agentId}
      query={address.domains}
      site={address.site}
      canEdit={canEdit}
      buttonVariant={variantOf(allow)}
    />
  );
  const hosts = address.domains.data?.domains.map(({ domain }) => domain) ?? [];
  const embedCode = (
    <DeployCode
      snippet={snippet}
      host={hosts[0] ?? ""}
      buttonVariant={variantOf(code)}
    />
  );

  // Nothing left to do: whether it works comes first, the rest is folded.
  if (address.hasAddress && isSeen) {
    return (
      <div className="flex flex-col gap-3">
        <WidgetStatus query={activity} />
        <div>
          <DoneRow
            title={t("agents.deploy.domainLabel")}
            // A member sees the addresses already: nothing more to open.
            openLabel={canEdit ? t("agents.deploy.edit") : null}
            summary={hosts.map((host) => (
              <span key={host} className="block wrap-anywhere">
                <bdi>{host}</bdi>
              </span>
            ))}
          >
            {addresses}
          </DoneRow>
          <DoneRow
            title={t("agents.deploy.snippetTitle")}
            openLabel={t("setup.live.showCode")}
          >
            {embedCode}
          </DoneRow>
        </div>
      </div>
    );
  }

  const steps = (
    <StepList
      aria-label={t("agents.deploy.stepper.label")}
      className="gap-3 [&_h2]:text-sm"
    >
      <WebsiteStep
        number={1}
        state={allow}
        title={t("agents.deploy.stepper.allow")}
      >
        {addresses}
      </WebsiteStep>
      <WebsiteStep
        number={2}
        state={code}
        title={t("agents.deploy.stepper.copy")}
      >
        {/* Neither works without an address: only their titles until then. */}
        {!address.isMissing && embedCode}
      </WebsiteStep>
      <WebsiteStep
        number={3}
        state={check}
        title={t("agents.deploy.stepper.verify")}
      >
        {!address.isMissing && <WidgetStatus query={activity} />}
      </WebsiteStep>
    </StepList>
  );
  // "Published" in the header is not yet "on the site": no address, no chat.
  if (!address.isMissing || !activity.data || isSeen) return steps;
  return (
    <div className="flex flex-col gap-4">
      <StatusDot tone="neutral" className="text-sm font-medium">
        {t("agents.deploy.notOnSite")}
      </StatusDot>
      {steps}
    </div>
  );
}

function WebsiteStep({ title, children, ...props }: StepProps) {
  const { t } = useTranslation("common");
  return (
    <Step
      title={<h2 className="inline">{title}</h2>}
      stateLabel={props.state === "done" ? t("ui.stepDone") : undefined}
      {...props}
    >
      {children && (
        <div className="flex w-full min-w-0 flex-col gap-3 pt-1 pb-3">
          {children}
        </div>
      )}
    </Step>
  );
}

/** A step that is behind us: its name, and one button that opens it again. */
function DoneRow({
  title,
  openLabel,
  summary,
  children,
}: {
  title: string;
  /** Null when there is nothing to open. */
  openLabel: string | null;
  summary?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="border-t">
      <SettingRow
        label={<h2>{title}</h2>}
        description={isOpen ? undefined : summary}
        className="not-last:border-b-0"
      >
        {openLabel && (
          <Button
            type="button"
            variant="outline"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? t("agents.deploy.hide") : openLabel}: ${title}`}
            onClick={() => setIsOpen(!isOpen)}
          >
            {isOpen ? t("agents.deploy.hide") : openLabel}
          </Button>
        )}
      </SettingRow>
      {isOpen && (
        <div className="flex min-w-0 flex-col gap-3 pb-5 text-sm">
          {children}
        </div>
      )}
    </div>
  );
}

const isFirstLoad = (query: UseQueryResult) =>
  query.isPending && query.errorUpdateCount === 0;

function WidgetStatus({ query }: { query: UseQueryResult<WidgetActivity> }) {
  const { t, i18n } = useTranslation("dashboard");

  if (!query.data) {
    return (
      <LoadErrorRow
        title={t("agents.deploy.statusError")}
        retryLabel={t("agents.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  const { lastConversationAt: last, embed } = query.data;
  const isSeen = !!(embed ?? last);
  const status = embed
    ? t("agents.deploy.statusLive", {
        domain: isolate(embedDomain(embed.origin)),
        time: formatRelativeTime(embed.lastSeenAt, i18n.language),
      })
    : last
      ? t("agents.deploy.statusDetected", {
          time: formatRelativeTime(last, i18n.language),
        })
      : t("agents.deploy.statusNotDetected");

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm">
      <div className="min-w-0 flex-1 basis-60">
        <StatusDot
          tone={isSeen ? "success" : "neutral"}
          className="items-baseline font-medium [&>span:last-child]:whitespace-normal"
        >
          {status}
        </StatusDot>
        {!isSeen && (
          <p className="text-muted-foreground mt-0.5 text-pretty">
            {t("agents.deploy.statusNotDetectedHint")}
          </p>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        disabled={query.isFetching}
        onClick={() => void query.refetch()}
      >
        {query.isFetching && <Spinner aria-hidden />}
        {t("agents.deploy.checkAgain")}
      </Button>
    </div>
  );
}
