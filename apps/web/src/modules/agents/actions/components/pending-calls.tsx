"use client";

import { useQueries } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { inbox as inboxApi } from "~/modules/inbox/lib/api";
import { formatDateTime, formatRelativeTime } from "~/modules/inbox/lib/format";

import { OneLine } from "../../behaviour/one-line";
import { draftFromAction } from "../lib/action-edit";
import { useDecideCall } from "../lib/use-decide-call";

import type { ActionInvocation, AgentAction } from "../lib/actions-api";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calls that change data and wait for this person, longest wait first. */
export function PendingCalls({
  orgId,
  orgSlug,
  agentId,
  calls,
  actions,
  isMain,
}: {
  orgId: string;
  orgSlug: string;
  agentId: string;
  calls: ActionInvocation[];
  actions: AgentAction[];
  /** The longest wait gets the page's one filled button. */
  isMain: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const decide = useDecideCall(orgId, agentId);
  const [now] = useState(() => Date.now());
  const inbox = pathsConfig.dashboard.organization(orgSlug).inbox;
  const waiting = calls.toSorted((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  const customers = useCustomers(orgId, waiting);

  return (
    <section
      aria-labelledby="pending-calls-title"
      className="bg-card rounded-xl border"
    >
      <h2
        id="pending-calls-title"
        className="font-heading px-4 pt-4 pb-1 text-base font-semibold"
      >
        {t("agents.actions.pending.title", { n: waiting.length })}
      </h2>
      <ul className="divide-y">
        {waiting.map((call, index) => {
          const isLate = now - Date.parse(call.createdAt) > DAY_MS;
          const isThis = decide.isPending && decide.variables.id === call.id;
          const action = actions.find(({ id }) => id === call.toolId);
          const customer = customers.get(call.conversationId ?? "");
          return (
            <li
              key={call.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1 basis-60">
                <p className="flex flex-wrap gap-x-1.5 font-medium">
                  <OneLine className="max-w-full">
                    {action?.displayName}
                  </OneLine>
                  {customer ? (
                    <span className="flex max-w-full min-w-0 gap-1.5">
                      <span aria-hidden>·</span>
                      <bdi
                        dir={customer.isName ? undefined : "ltr"}
                        className="truncate"
                      >
                        {customer.text}
                      </bdi>
                    </span>
                  ) : null}
                </p>
                <CallArguments args={call.inputArgs} action={action} />
                <p className="text-muted-foreground flex flex-wrap gap-x-3 text-[0.8125rem]">
                  <time
                    dateTime={call.createdAt}
                    title={formatDateTime(call.createdAt, i18n.language)}
                    className={cn(isLate && "text-warning")}
                  >
                    {formatRelativeTime(call.createdAt, i18n.language)}
                  </time>
                  {call.conversationId ? (
                    <Link
                      href={inbox.conversation(call.conversationId)}
                      className="text-foreground underline underline-offset-4"
                    >
                      {t("agents.actions.calls.conversation")}
                    </Link>
                  ) : (
                    <span>{t("agents.actions.calls.manual")}</span>
                  )}
                </p>
              </div>
              <div className="flex gap-2 max-sm:w-full max-sm:*:flex-1">
                <Button
                  type="button"
                  size="sm"
                  variant={isMain && index === 0 ? "default" : "outline"}
                  disabled={decide.isPending}
                  onClick={() =>
                    decide.mutate({ id: call.id, decision: "approve" })
                  }
                >
                  {isThis && decide.variables.decision === "approve" ? (
                    <Spinner aria-hidden />
                  ) : null}
                  {t("agents.actions.calls.approve")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={decide.isPending}
                  onClick={() =>
                    decide.mutate({ id: call.id, decision: "reject" })
                  }
                >
                  {t("agents.actions.calls.reject")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Who asked, by conversation: the name, else the phone or the email. Only an
 * extra: a chat that is gone or has no contact leaves its row without one.
 */
function useCustomers(orgId: string, calls: readonly ActionInvocation[]) {
  const ids = [...new Set(calls.flatMap((call) => call.conversationId ?? []))];
  const chats = useQueries({
    queries: ids.map((id) => ({
      ...inboxApi.queries.conversation(orgId, id),
      refetchInterval: false as const,
      retry: false,
    })),
  });
  const customers = new Map<string, { text: string; isName: boolean }>();
  for (const [index, id] of ids.entries()) {
    const contact = chats[index]?.data?.conversation.contact;
    const name = contact?.name?.trim();
    const text = name || contact?.phone || contact?.email;
    if (text) customers.set(id, { text, isName: !!name });
  }
  return customers;
}

/** What will be sent, so nobody confirms a call unseen. */
function CallArguments({
  args,
  action,
}: {
  args: Record<string, unknown>;
  action?: AgentAction;
}) {
  const entries = Object.entries(args);
  if (entries.length === 0) return null;
  const params = action ? draftFromAction(action).params : [];
  return (
    <ul className="wrap-anywhere">
      {entries.map(([key, value]) => (
        <li key={key} className="line-clamp-2">
          <bdi className="text-muted-foreground">
            {params.find((param) => param.key === key)?.description || key}
          </bdi>
          {": "}
          <bdi>{typeof value === "string" ? value : JSON.stringify(value)}</bdi>
        </li>
      ))}
    </ul>
  );
}
