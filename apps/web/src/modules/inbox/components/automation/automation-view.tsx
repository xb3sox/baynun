"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { notApplied, skipReasonOf } from "../../lib/automation";
import { automation } from "../../lib/automation-api";
import { formatRelativeTime } from "../../lib/format";
import { useErrorMessage } from "../../lib/use-inbox-mutations";
import { AutomationFormDialog } from "./automation-editor";

import type {
  AutomationMacro,
  AutomationRule,
  RuleRun,
} from "../../lib/automation";
import type { AutomationFormValues } from "./automation-editor";

/**
 * Settings → Automation (issue #479): admins and owners create rules that
 * the worker runs on inbox events, and macros staff run from a thread or the
 * command palette.
 */
export function AutomationView() {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();

  return (
    <>
      <SettingsHeading
        title={t("automation.title")}
        description={t("automation.description")}
      />
      {activeOrganization ? (
        <Tabs
          defaultValue="rules"
          className="mt-4 w-full [contain:inline-size]"
        >
          <TabsList>
            <TabsTrigger value="rules">
              {t("automation.tabs.rules")}
            </TabsTrigger>
            <TabsTrigger value="macros">
              {t("automation.tabs.macros")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="rules">
            <RulesPanel organizationId={activeOrganization.id} />
          </TabsContent>
          <TabsContent value="macros">
            <MacrosPanel organizationId={activeOrganization.id} />
          </TabsContent>
        </Tabs>
      ) : (
        <Skeleton className="mt-4 h-40 w-full" />
      )}
    </>
  );
}

/** Invalidates the automation queries of the workspace after a change. */
function useRefresh(organizationId: string) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: automation.key(organizationId),
    });
}

function RulesPanel({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(automation.queries.rules(organizationId));
  const message = useErrorMessage();
  const refresh = useRefresh(organizationId);
  const [creating, setCreating] = useState(false);
  const create = useMutation({
    ...automation.mutations.createRule,
    onSuccess: async () => {
      await refresh();
      setCreating(false);
      toast.add({ title: t("automation.rules.created"), type: "success" });
    },
    // Shown inline by the dialog.
    onError: () => undefined,
  });

  return (
    <section className="flex flex-col gap-4 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground max-w-prose text-sm">
          {t("automation.rules.intro")}
        </p>
        <Button
          size="sm"
          onClick={() => {
            create.reset();
            setCreating(true);
          }}
        >
          <Icons.Plus aria-hidden />
          {t("automation.rules.new")}
        </Button>
      </div>
      {query.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("automation.loadError")}
          retryLabel={t("automation.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.rules.length === 0 ? (
        <EmptyRow
          title={t("automation.rules.empty")}
          hint={t("automation.rules.emptyHint")}
        />
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {query.data.rules.map((rule) => (
            <RuleRow
              key={rule.id}
              organizationId={organizationId}
              rule={rule}
            />
          ))}
        </ul>
      )}
      <AutomationFormDialog
        kind="rule"
        organizationId={organizationId}
        open={creating}
        onOpenChange={setCreating}
        pending={create.isPending}
        error={create.error ? message(create.error) : null}
        onSubmit={(values) => create.mutate({ organizationId, ...values })}
      />
    </section>
  );
}

function RuleRow({
  organizationId,
  rule,
}: {
  organizationId: string;
  rule: AutomationRule;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefresh(organizationId);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [showRuns, setShowRuns] = useState(false);
  const update = useMutation({
    ...automation.mutations.updateRule,
    onSuccess: async (_, variables) => {
      await refresh();
      setEditing(false);
      if (variables.name !== undefined) {
        toast.add({ title: t("automation.rules.updated"), type: "success" });
      }
    },
    onError: (error, variables) => {
      // The dialog shows its own errors; the switch toasts.
      if (variables.name === undefined) {
        toast.add({ title: message(error), type: "error" });
      }
    },
  });
  const remove = useMutation({
    ...automation.mutations.deleteRule,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("automation.rules.deleted"), type: "success" });
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });

  return (
    <li className="flex flex-wrap items-start gap-3 p-3">
      <Switch
        checked={rule.enabled}
        disabled={update.isPending}
        aria-label={t("automation.rules.enabledLabel", { name: rule.name })}
        onCheckedChange={(enabled) =>
          update.mutate({ organizationId, ruleId: rule.id, enabled })
        }
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span dir="auto" className="truncate text-sm font-medium">
          {rule.name}
        </span>
        <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="outline">
            {t(`automation.events.${rule.event}`)}
          </Badge>
          <span>
            {t("automation.rules.summary", {
              conditions: rule.conditions.length,
              actions: rule.actions
                .map((a) => t(`automation.actions.${a.type}`))
                .join(i18n.language === "ar" ? "، " : ", "),
            })}
          </span>
          <span aria-hidden>·</span>
          <span>
            {rule.lastRunAt
              ? t("automation.rules.lastRun", {
                  time: formatRelativeTime(rule.lastRunAt, i18n.language),
                })
              : t("automation.rules.neverRan")}
          </span>
        </div>
      </div>
      {confirming ? (
        <div className="flex items-center gap-2">
          <span dir="auto" className="text-sm">
            {t("automation.confirmDelete", { name: rule.name })}
          </span>
          <Button
            size="sm"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ organizationId, ruleId: rule.id })}
          >
            {t("automation.delete")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirming(false)}
          >
            {t("automation.cancel")}
          </Button>
        </div>
      ) : (
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-haspopup="dialog"
            onClick={() => setShowRuns(true)}
          >
            {t("automation.runs.open")}
            <span className="sr-only">: {rule.name}</span>
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`${t("automation.edit")}: ${rule.name}`}
            onClick={() => {
              update.reset();
              setEditing(true);
            }}
          >
            <Icons.Pencil aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`${t("automation.delete")}: ${rule.name}`}
            onClick={() => setConfirming(true)}
          >
            <Icons.Trash aria-hidden />
          </Button>
        </div>
      )}
      <AutomationFormDialog
        kind="rule"
        organizationId={organizationId}
        open={editing}
        onOpenChange={setEditing}
        initial={rule}
        pending={update.isPending}
        error={update.error ? message(update.error) : null}
        onSubmit={(values: AutomationFormValues) =>
          update.mutate({ organizationId, ruleId: rule.id, ...values })
        }
      />
      <RunLogDialog
        organizationId={organizationId}
        rule={rule}
        open={showRuns}
        onOpenChange={setShowRuns}
      />
    </li>
  );
}

/** What the rule did on recent events, newest first (kept 30 days). */
function RunLogDialog({
  organizationId,
  rule,
  open,
  onOpenChange,
}: {
  organizationId: string;
  rule: AutomationRule;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    ...automation.queries.runs(organizationId, rule.id),
    enabled: open,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("automation.runs.title", { name: rule.name })}
          </DialogTitle>
          <DialogDescription>
            {t("automation.runs.description")}
          </DialogDescription>
        </DialogHeader>
        {query.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : query.isError ? (
          <LoadErrorRow
            title={t("automation.loadError")}
            retryLabel={t("automation.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : query.data.runs.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("automation.runs.empty")}
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {query.data.runs.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

const RUN_BADGE: Record<
  RuleRun["status"],
  "success" | "secondary" | "destructive"
> = {
  succeeded: "success",
  partial: "secondary",
  failed: "destructive",
};

function RunRow({ run }: { run: RuleRun }) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const missed = notApplied(run.results);
  const slug = activeOrganization?.slug;

  return (
    <li className="flex flex-col gap-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={RUN_BADGE[run.status]}>
          {t(`automation.runs.status.${run.status}`)}
        </Badge>
        <span className="text-muted-foreground text-xs">
          {t(`automation.events.${run.event}`)} ·{" "}
          {formatRelativeTime(run.createdAt, i18n.language)}
        </span>
        {slug ? (
          <Link
            className="text-primary ms-auto text-xs underline-offset-2 hover:underline"
            href={pathsConfig.dashboard
              .organization(slug)
              .inbox.conversation(run.conversationId)}
          >
            {t("automation.runs.openConversation")}
          </Link>
        ) : null}
      </div>
      <p className="text-muted-foreground text-xs">
        {run.results
          .map((r) => t(`automation.actions.${r.type}`))
          .join(i18n.language === "ar" ? "، " : ", ")}
      </p>
      {missed.map((r, index) => (
        <p
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          className="text-destructive text-xs"
        >
          {t(`automation.actions.${r.type}`)}:{" "}
          {t(`automation.skip.${skipReasonOf(r.code)}`)}
        </p>
      ))}
    </li>
  );
}

function MacrosPanel({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(automation.queries.macros(organizationId));
  const message = useErrorMessage();
  const refresh = useRefresh(organizationId);
  const [creating, setCreating] = useState(false);
  const create = useMutation({
    ...automation.mutations.createMacro,
    onSuccess: async () => {
      await refresh();
      setCreating(false);
      toast.add({ title: t("automation.macros.created"), type: "success" });
    },
    // Shown inline by the dialog.
    onError: () => undefined,
  });

  return (
    <section className="flex flex-col gap-4 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground max-w-prose text-sm">
          {t("automation.macros.intro")}
        </p>
        <Button
          size="sm"
          onClick={() => {
            create.reset();
            setCreating(true);
          }}
        >
          <Icons.Plus aria-hidden />
          {t("automation.macros.new")}
        </Button>
      </div>
      {query.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("automation.loadError")}
          retryLabel={t("automation.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.macros.length === 0 ? (
        <EmptyRow
          title={t("automation.macros.empty")}
          hint={t("automation.macros.emptyHint")}
        />
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {query.data.macros.map((macro) => (
            <MacroRow
              key={macro.id}
              organizationId={organizationId}
              macro={macro}
            />
          ))}
        </ul>
      )}
      <AutomationFormDialog
        kind="macro"
        organizationId={organizationId}
        open={creating}
        onOpenChange={setCreating}
        pending={create.isPending}
        error={create.error ? message(create.error) : null}
        onSubmit={({ name, actions }) =>
          create.mutate({ organizationId, name, actions })
        }
      />
    </section>
  );
}

function MacroRow({
  organizationId,
  macro,
}: {
  organizationId: string;
  macro: AutomationMacro;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefresh(organizationId);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const update = useMutation({
    ...automation.mutations.updateMacro,
    onSuccess: async () => {
      await refresh();
      setEditing(false);
      toast.add({ title: t("automation.macros.updated"), type: "success" });
    },
    // Shown inline by the dialog.
    onError: () => undefined,
  });
  const remove = useMutation({
    ...automation.mutations.deleteMacro,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("automation.macros.deleted"), type: "success" });
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });

  return (
    <li className="flex flex-wrap items-start gap-3 p-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span dir="auto" className="truncate text-sm font-medium">
          {macro.name}
        </span>
        <span className="text-muted-foreground text-xs">
          {macro.actions
            .map((a) => t(`automation.actions.${a.type}`))
            .join(i18n.language === "ar" ? "، " : ", ")}
        </span>
      </div>
      {confirming ? (
        <div className="flex items-center gap-2">
          <span dir="auto" className="text-sm">
            {t("automation.confirmDelete", { name: macro.name })}
          </span>
          <Button
            size="sm"
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ organizationId, macroId: macro.id })}
          >
            {t("automation.delete")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirming(false)}
          >
            {t("automation.cancel")}
          </Button>
        </div>
      ) : (
        <div className="flex gap-1">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`${t("automation.edit")}: ${macro.name}`}
            onClick={() => {
              update.reset();
              setEditing(true);
            }}
          >
            <Icons.Pencil aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`${t("automation.delete")}: ${macro.name}`}
            onClick={() => setConfirming(true)}
          >
            <Icons.Trash aria-hidden />
          </Button>
        </div>
      )}
      <AutomationFormDialog
        kind="macro"
        organizationId={organizationId}
        open={editing}
        onOpenChange={setEditing}
        initial={{ name: macro.name, actions: macro.actions }}
        pending={update.isPending}
        error={update.error ? message(update.error) : null}
        onSubmit={({ name, actions }) =>
          update.mutate({ organizationId, macroId: macro.id, name, actions })
        }
      />
    </li>
  );
}

function EmptyRow({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="text-muted-foreground flex flex-col items-center gap-1 rounded-lg border border-dashed p-6 text-center text-sm">
      <span className="text-foreground font-medium">{title}</span>
      <span>{hint}</span>
    </div>
  );
}
