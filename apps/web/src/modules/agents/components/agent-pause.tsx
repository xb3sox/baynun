"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { agents } from "../lib/api";

interface PausableAgent {
  readonly id: string;
  readonly name: string;
}

function useAgentSwitch(agentId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const orgId = useActiveOrganization().activeOrganization?.id ?? "";

  return useMutation({
    mutationFn: (status: "active" | "paused") =>
      agents.setStatus(orgId, agentId, status),
    onSuccess: (_result, status) =>
      toast.add({
        title: t(
          status === "paused" ? "agents.pause.paused" : "agents.pause.turnedOn",
        ),
        type: "success",
      }),
    // A refusal too: a teammate may have changed it first.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
        queryClient.invalidateQueries({ queryKey: ["agents", orgId] }),
      ]),
  });
}

/** Asks before the agent stops replying. Rendered while it is open. */
export function PauseAgentDialog({
  agent,
  onClose,
}: {
  agent: PausableAgent;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const pause = useAgentSwitch(agent.id);

  return (
    <ConfirmDialog
      open
      onOpenChange={(isOpen) => !isOpen && onClose()}
      title={t("agents.pause.title", { name: agent.name })}
      description={t("agents.pause.body")}
      confirmLabel={t("agents.pause.action")}
      keepOpen
      pending={pause.isPending}
      error={pause.isError ? t("agents.pause.error") : null}
      onConfirm={() => pause.mutate("paused", { onSuccess: onClose })}
    />
  );
}

/** One tap: turning it on again needs no question. */
export function TurnOnAgentButton({
  agent,
  className,
}: {
  agent: PausableAgent;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  const turnOn = useAgentSwitch(agent.id);

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      aria-label={t("agents.pause.turnOnNamed", { name: agent.name })}
      disabled={turnOn.isPending}
      onClick={() =>
        turnOn.mutate("active", {
          onError: () =>
            toast.add({ title: t("agents.pause.error"), type: "error" }),
        })
      }
    >
      {turnOn.isPending && <Spinner />}
      {t("agents.pause.turnOn")}
    </Button>
  );
}

/** Under the agent's header on all its pages, while it is paused. */
export function AgentPausedNotice({
  agent,
  canTurnOn,
}: {
  agent: PausableAgent;
  canTurnOn: boolean;
}) {
  const { t } = useTranslation("dashboard");

  return (
    <Alert className="items-center">
      <Icons.TriangleAlert aria-hidden className="text-warning!" />
      <AlertDescription className="text-foreground! flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {t("agents.pause.notice")}
        {canTurnOn && (
          <TurnOnAgentButton agent={agent} className="max-md:min-h-11" />
        )}
      </AlertDescription>
    </Alert>
  );
}
