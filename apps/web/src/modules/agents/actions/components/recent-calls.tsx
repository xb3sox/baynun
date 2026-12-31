"use client";

import Link from "next/link";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { formatDateTime, formatRelativeTime } from "~/modules/inbox/lib/format";

import { OneLine } from "../../behaviour/one-line";

import type { ActionInvocation, AgentAction } from "../lib/actions-api";

const PAGE = 20;

const TONES = {
  pending_approval: "warning",
  approved: "neutral",
  rejected: "neutral",
  executed: "success",
  failed: "danger",
  blocked: "danger",
} as const satisfies Record<ActionInvocation["status"], string>;

/** The log: every call, how it ended, and the chat it came from. */
export function RecentCalls({
  orgSlug,
  calls,
  actions,
}: {
  orgSlug: string;
  calls: ActionInvocation[];
  actions: AgentAction[];
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [shown, setShown] = useState(PAGE);
  const inbox = pathsConfig.dashboard.organization(orgSlug).inbox;

  if (calls.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("agents.actions.calls.empty")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <RecordList
        aria-label={t("agents.actions.calls.title")}
        columns="minmax(0,1fr) 8rem 7rem 7rem"
        headers={[
          t("agents.actions.columns.name"),
          t("agents.actions.calls.status"),
          t("agents.actions.calls.source"),
          t("agents.actions.calls.time"),
        ]}
        isLastAtEnd
      >
        {calls.slice(0, shown).map((call) => {
          const name = (
            <OneLine>
              {actions.find(({ id }) => id === call.toolId)?.displayName}
            </OneLine>
          );
          return (
            <RecordRow key={call.id}>
              <div className="min-w-0 font-medium">
                {call.conversationId ? (
                  <RecordLink
                    render={
                      <Link href={inbox.conversation(call.conversationId)} />
                    }
                  >
                    {name}
                  </RecordLink>
                ) : (
                  name
                )}
              </div>
              <RecordCell
                label={t("agents.actions.calls.status")}
                phone="below"
                className="text-foreground"
              >
                <StatusDot tone={TONES[call.status]} className="max-md:text-xs">
                  {t(`agents.actions.status.${call.status}`)}
                </StatusDot>
              </RecordCell>
              <RecordCell label={t("agents.actions.calls.source")}>
                {t(
                  call.conversationId
                    ? "agents.actions.calls.chat"
                    : "agents.actions.calls.manual",
                )}
              </RecordCell>
              <RecordCell
                label={t("agents.actions.calls.time")}
                phone="end"
                className="max-md:text-xs"
              >
                <time
                  dateTime={call.createdAt}
                  title={formatDateTime(call.createdAt, i18n.language)}
                >
                  {formatRelativeTime(call.createdAt, i18n.language)}
                </time>
              </RecordCell>
            </RecordRow>
          );
        })}
      </RecordList>
      {calls.length > shown ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => setShown(shown + PAGE)}
        >
          {t("agents.actions.calls.more")}
        </Button>
      ) : null}
    </div>
  );
}
