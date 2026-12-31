"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { LoadingStatus } from "~/modules/organization/members/loading-status";

import { notApplied, skipReasonOf } from "../../lib/automation";
import { automation } from "../../lib/automation-api";
import { formatRelativeTime } from "../../lib/format";
import { useActionNames } from "./parts";

import type { AutomationRule, RuleRun } from "../../lib/automation";

/** What the rule did on recent events, newest first (kept 30 days). */
export function RunLogSheet({
  organizationId,
  rule,
  onClose,
}: {
  readonly organizationId: string;
  readonly rule: AutomationRule | null;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const popup = useRef<HTMLDivElement>(null);
  /** The last one stays while the sheet slides out. */
  const [shown, setShown] = useState(rule);
  if (rule && rule !== shown) setShown(rule);

  return (
    <Sheet open={rule !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent ref={popup} size="sm" initialFocus={popup}>
        {shown ? (
          <>
            <SheetHeader>
              <SheetTitle className="text-base font-semibold sm:py-1">
                {t("automation.runs.title", { name: isolate(shown.name) })}
              </SheetTitle>
              <SheetDescription>
                {t("automation.runs.description")}
              </SheetDescription>
            </SheetHeader>
            <SheetBody className="pb-6">
              <RunLog
                key={shown.id}
                organizationId={organizationId}
                ruleId={shown.id}
              />
            </SheetBody>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function RunLog({
  organizationId,
  ruleId,
}: {
  organizationId: string;
  ruleId: string;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(automation.queries.runs(organizationId, ruleId));

  if (!query.data) {
    return query.isError ? (
      <LoadErrorRow
        title={t("automation.runs.loadError")}
        retryLabel={t("records.retry")}
        onRetry={() => query.refetch()}
      />
    ) : (
      <LoadingStatus>
        <div aria-hidden className="divide-border divide-y border-t">
          {["w-44", "w-36", "w-40"].map((width) => (
            <div key={width} className="flex h-17 items-center">
              <Bone className={`h-3 rounded-full ${width}`} />
            </div>
          ))}
        </div>
      </LoadingStatus>
    );
  }
  if (query.data.runs.length === 0) {
    return (
      <EmptyState icon={<Icons.Zap />} title={t("automation.runs.empty")} />
    );
  }
  return (
    <ul
      className="divide-border divide-y border-t"
      aria-label={t("automation.runs.open")}
    >
      {query.data.runs.map((run) => (
        <RunRow key={run.id} run={run} />
      ))}
    </ul>
  );
}

const RUN_TONES = {
  succeeded: "success",
  partial: "warning",
  failed: "danger",
} as const satisfies Record<RuleRun["status"], string>;

function RunRow({ run }: { run: RuleRun }) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const actionNames = useActionNames();
  const slug = activeOrganization?.slug;

  return (
    <li className="flex flex-col gap-1 py-3">
      <div className="flex items-center justify-between gap-4">
        <StatusDot tone={RUN_TONES[run.status]}>
          {t(`automation.runs.status.${run.status}`)}
        </StatusDot>
        {slug ? (
          <TurboLink
            className="text-primary focus-visible:outline-ring inline-flex min-h-6 items-center rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-solid max-md:min-h-11"
            href={pathsConfig.dashboard
              .organization(slug)
              .inbox.conversation(run.conversationId)}
          >
            {t("automation.runs.openConversation")}
          </TurboLink>
        ) : null}
      </div>
      <p className="text-muted-foreground text-xs">
        {t(`automation.events.${run.event}`)} ·{" "}
        {formatRelativeTime(run.createdAt, i18n.language)} ·{" "}
        {actionNames(run.results)}
      </p>
      {notApplied(run.results).map((result, index) => (
        <p
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          className="text-xs"
        >
          {t(`automation.actions.${result.type}`)}:{" "}
          {t(`automation.skip.${skipReasonOf(result.code)}`)}
        </p>
      ))}
    </li>
  );
}
