"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { focusList } from "~/modules/organization/lib/focus-list";
import { LoadingStatus } from "~/modules/organization/members/loading-status";
import {
  PanelHead,
  PanelSkeleton,
} from "~/modules/organization/settings/section-panel";

import { automation } from "../../lib/automation-api";
import { formatRelativeTime } from "../../lib/format";
import { useErrorMessage } from "../../lib/use-inbox-mutations";
import { AutomationSheet } from "./automation-editor";
import {
  DeleteDialog,
  EditLink,
  NewButton,
  useRefreshAutomation,
} from "./parts";
import { useRuleSentence } from "./rule-sentence";
import { RunLogSheet } from "./run-log";

import type { AutomationRule } from "../../lib/automation";
import type { AutomationFormValues } from "./automation-editor";

const COLUMNS = "2.5rem minmax(0,1fr) auto 1rem";

/** Rules the worker runs by itself on inbox events. */
export function RulesPanel({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefreshAutomation(organizationId);
  const query = useQuery(automation.queries.rules(organizationId));
  const [editing, setEditing] = useState<AutomationRule | "new" | null>(null);
  const [logOf, setLogOf] = useState<AutomationRule | null>(null);
  const [deleting, setDeleting] = useState<AutomationRule | null>(null);

  const saved = async (title: string) => {
    await refresh();
    setEditing(null);
    toast.add({ title, type: "success" });
  };
  const create = useMutation({
    ...automation.mutations.createRule,
    onSuccess: () => saved(t("automation.rules.created")),
    // Said in the sheet.
    onError: () => undefined,
  });
  const update = useMutation({
    ...automation.mutations.updateRule,
    onSuccess: () => saved(t("automation.rules.updated")),
    onError: () => undefined,
  });
  const save = editing === "new" ? create : update;

  const open = (rule: AutomationRule | "new") => {
    create.reset();
    update.reset();
    setEditing(rule);
  };
  const handleSubmit = (values: AutomationFormValues) => {
    if (editing === "new") create.mutate({ organizationId, ...values });
    else if (editing) {
      update.mutate({ organizationId, ruleId: editing.id, ...values });
    }
  };

  if (!query.data) {
    return query.isError ? (
      <LoadErrorRow
        title={t("automation.rules.loadError")}
        retryLabel={t("records.retry")}
        onRetry={() => query.refetch()}
      />
    ) : (
      <RulesSkeleton />
    );
  }

  const { rules } = query.data;
  const add = (
    <NewButton onClick={() => open("new")}>
      {t("automation.rules.new")}
    </NewButton>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {rules.length > 0 ? (
        <>
          <PanelHead action={add} />
          <RecordList
            columns={COLUMNS}
            isLastAtEnd
            aria-label={t("automation.tabs.rules")}
          >
            {rules.map((rule) => (
              <RuleRow
                key={rule.id}
                organizationId={organizationId}
                rule={rule}
                onEdit={() => open(rule)}
                onOpenLog={() => setLogOf(rule)}
                onDelete={() => setDeleting(rule)}
              />
            ))}
          </RecordList>
        </>
      ) : (
        <EmptyState
          icon={<Icons.Zap />}
          title={t("automation.rules.empty")}
          description={t("automation.rules.emptyHint")}
        >
          {add}
        </EmptyState>
      )}
      <AutomationSheet
        kind="rule"
        organizationId={organizationId}
        item={editing}
        pending={save.isPending}
        error={save.error ? message(save.error) : null}
        onClose={() => setEditing(null)}
        onSubmit={handleSubmit}
      />
      <RunLogSheet
        organizationId={organizationId}
        rule={logOf}
        onClose={() => setLogOf(null)}
      />
      <DeleteRule
        organizationId={organizationId}
        rule={deleting}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}

export function RulesSkeleton() {
  return (
    <LoadingStatus>
      <PanelSkeleton
        columns="minmax(0,1fr) auto"
        cells={1}
        hasAction
        className="max-md:min-h-23 md:min-h-16.5"
      />
    </LoadingStatus>
  );
}

function RuleRow({
  organizationId,
  rule,
  onEdit,
  onOpenLog,
  onDelete,
}: {
  organizationId: string;
  rule: AutomationRule;
  onEdit: () => void;
  onOpenLog: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const message = useErrorMessage();
  const sentence = useRuleSentence();
  const refresh = useRefreshAutomation(organizationId);
  // The switch saves itself, and shows the new state while it does.
  const toggle = useMutation({
    ...automation.mutations.updateRule,
    onSuccess: refresh,
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });
  const enabled = toggle.isPending
    ? (toggle.variables.enabled ?? rule.enabled)
    : rule.enabled;
  const lastRun = rule.lastRunAt
    ? t("automation.rules.lastRun", {
        time: formatRelativeTime(rule.lastRunAt, i18n.language),
      })
    : t("automation.rules.neverRan");

  return (
    <RecordRow className="max-md:grid-cols-[2.5rem_minmax(0,1fr)_auto] max-md:py-3 md:py-2.5">
      {/* Above the row's own link, with room for a thumb. */}
      <div className="relative z-1 flex max-md:-my-2 max-md:min-h-11 max-md:items-center">
        <Switch
          checked={enabled}
          disabled={toggle.isPending}
          aria-label={t("automation.rules.enabledLabel", {
            name: isolate(rule.name),
          })}
          onCheckedChange={(next) =>
            toggle.mutate({ organizationId, ruleId: rule.id, enabled: next })
          }
        />
      </div>
      <div className="min-w-0">
        <EditLink name={rule.name} onClick={onEdit} />
        <p className="text-muted-foreground line-clamp-2 text-pretty wrap-anywhere max-md:line-clamp-none max-md:text-xs">
          {sentence(rule)}
        </p>
        <p className="text-muted-foreground text-xs md:hidden">{lastRun}</p>
      </div>
      <RecordCell>{lastRun}</RecordCell>
      <RecordActions className="max-md:col-start-3">
        <RowMenu name={isolate(rule.name)}>
          <DropdownMenuItem onClick={onOpenLog}>
            {t("automation.runs.open")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onEdit}>
            {t("automation.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            {t("automation.delete")}
          </DropdownMenuItem>
        </RowMenu>
      </RecordActions>
    </RecordRow>
  );
}

function DeleteRule({
  organizationId,
  rule,
  onClose,
}: {
  organizationId: string;
  rule: AutomationRule | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefreshAutomation(organizationId);
  /** The last one stays while the question fades out. */
  const [shown, setShown] = useState(rule);
  if (rule && rule !== shown) setShown(rule);
  const remove = useMutation({
    ...automation.mutations.deleteRule,
    onError: () => undefined,
    onSuccess: async () => {
      onClose();
      toast.add({ title: t("automation.rules.deleted"), type: "success" });
      await refresh();
      focusList();
    },
  });
  return (
    <DeleteDialog
      name={shown?.name ?? ""}
      description={t("automation.rules.deleteBody")}
      isOpen={rule !== null}
      isPending={remove.isPending}
      error={remove.error ? message(remove.error) : null}
      onClose={() => {
        onClose();
        remove.reset();
      }}
      onConfirm={() =>
        rule && remove.mutate({ organizationId, ruleId: rule.id })
      }
    />
  );
}
