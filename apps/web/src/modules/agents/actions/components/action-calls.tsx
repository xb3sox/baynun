"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  decideInvocation,
  fetchInvocations,
  invocationsKey,
} from "../lib/actions-api";

import type { ActionInvocation, AgentAction } from "../lib/actions-api";

const STATUS_VARIANT = {
  pending_approval: "secondary",
  approved: "secondary",
  rejected: "outline",
  executed: "success",
  failed: "destructive",
  blocked: "destructive",
} as const satisfies Record<ActionInvocation["status"], string>;

/**
 * The latest HTTP action calls, newest first, with the conversation each
 * came from. Members who manage tools can confirm or reject pending writes.
 */
export function ActionCalls({
  orgId,
  orgSlug,
  agentId,
  actions,
  canDecide,
}: {
  orgId: string;
  orgSlug: string;
  agentId: string;
  actions: AgentAction[];
  /** Has `agent:tools`; others see pending calls without the buttons. */
  canDecide: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const callsQuery = useQuery({
    queryKey: invocationsKey(orgId, agentId),
    queryFn: () => fetchInvocations(orgId, agentId),
    enabled: !!orgId,
  });

  const decide = useMutation({
    mutationFn: ({
      id,
      decision,
    }: {
      id: string;
      decision: "approve" | "reject";
    }) => decideInvocation(orgId, agentId, id, decision),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: invocationsKey(orgId, agentId),
      }),
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });

  const names = new Map(actions.map((action) => [action.id, action]));
  const time = new Intl.DateTimeFormat(i18n.language, {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const routes = pathsConfig.dashboard.organization(orgSlug).inbox;
  // The API returns HTTP action calls only; deleting an action deletes its calls.
  const calls = callsQuery.data ?? [];

  return (
    <section
      aria-labelledby="action-calls-title"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id="action-calls-title" className="text-lg font-semibold">
          {t("agents.actions.calls.title")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("agents.actions.calls.description")}
        </p>
      </div>
      {callsQuery.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : calls.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("agents.actions.calls.empty")}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {calls.map((call) => (
            <li
              key={call.id}
              className="flex flex-col gap-2 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <bdi dir="auto" className="font-medium">
                    {names.get(call.toolId)?.displayName}
                  </bdi>
                  <Badge variant={STATUS_VARIANT[call.status]}>
                    {t(`agents.actions.status.${call.status}`)}
                  </Badge>
                </div>
                <p className="text-muted-foreground text-xs">
                  {time.format(new Date(call.createdAt))}
                  {" · "}
                  {call.conversationId ? (
                    <Link
                      className="text-primary underline-offset-4 hover:underline"
                      href={routes.conversation(call.conversationId)}
                    >
                      {t("agents.actions.calls.conversation")}
                    </Link>
                  ) : (
                    t("agents.actions.calls.manual")
                  )}
                </p>
              </div>
              {canDecide && call.status === "pending_approval" && (
                <div className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={decide.isPending}
                    onClick={() =>
                      decide.mutate({ id: call.id, decision: "reject" })
                    }
                  >
                    {t("agents.actions.calls.reject")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={decide.isPending}
                    onClick={() =>
                      decide.mutate({ id: call.id, decision: "approve" })
                    }
                  >
                    {t("agents.actions.calls.approve")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
