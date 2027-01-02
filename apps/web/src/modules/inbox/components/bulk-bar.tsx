"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { inbox } from "../lib/api";
import { BULK_MAX, bulkSummary } from "../lib/bulk";
import { ONE_LINE } from "../lib/one-line";
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { LabelChip } from "./label-chip";

import type { BulkAction } from "../lib/api";
import type { SelectionState } from "../lib/bulk";
import type { InboxView } from "../lib/state";

/** Words only, so all of them fit the narrow list. */
const ACTION = "px-2 has-[>svg]:pe-1.5";

/**
 * Actions for the conversations checked in the list (issue #517): assign to
 * a person or team, add or remove a label, and resolve them, or reopen them in
 * the Resolved view. The server checks each conversation and writes each
 * change to the audit log; the toast says how many were updated and skipped.
 * As tall as the search and the view picker it stands in for.
 */
export function BulkBar({
  organizationId,
  currentUserId,
  view,
  selectedIds,
  selection,
  onToggleAll,
  onDone,
  onCancel,
}: {
  organizationId: string;
  currentUserId: string | undefined;
  view: InboxView;
  /** Selected conversations the list shows, in list order. */
  selectedIds: string[];
  selection: SelectionState;
  onToggleAll: (checked: boolean) => void;
  /** Called after a request, so the selection can be cleared. */
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const message = useErrorMessage();
  const teamsQuery = useQuery(inbox.queries.teams(organizationId));
  const labelsQuery = useQuery(inbox.queries.labels(organizationId));
  const staff = teamsQuery.data?.staff ?? [];
  const teams = teamsQuery.data?.teams ?? [];
  const labels = labelsQuery.data?.labels ?? [];
  const key = inbox.key(organizationId);

  const bulk = useMutation({
    ...inbox.mutations.bulk,
    onSuccess: async ({ results }) => {
      const { done, skipped } = bulkSummary(results);
      toast.add({
        title:
          skipped > 0
            ? t("inbox.bulk.result", { done, skipped })
            : t("inbox.bulk.resultAll", { done }),
        type: skipped > 0 && done === 0 ? "error" : "success",
      });
      onDone();
      await Promise.all(
        ["conversations", "conversation", "counts", "teams"].map((part) =>
          queryClient.invalidateQueries({ queryKey: [...key, part] }),
        ),
      );
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });

  const isResolvedView = view === "closed";
  const count = selectedIds.length;
  const tooMany = count > BULK_MAX;
  const disabled = count === 0 || tooMany || bulk.isPending;
  const run = (action: BulkAction) =>
    bulk.mutate({ organizationId, conversationIds: selectedIds, action });

  return (
    <div
      role="toolbar"
      aria-label={t("inbox.bulk.barLabel")}
      tabIndex={-1}
      onKeyDown={(event) => {
        // Not the Escape that closes one of its menus.
        const isInside = event.currentTarget.contains(event.target as Node);
        if (event.key === "Escape" && isInside) onCancel();
      }}
      className="flex min-h-20 flex-col gap-1 outline-none max-md:min-h-11 max-md:gap-0"
    >
      <div className="flex h-9 items-center gap-1 max-md:h-11">
        {/* The box stands over the rows' own boxes, and all of it is the target. */}
        <label className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3">
          <span className="flex w-9 shrink-0 justify-center">
            <Checkbox
              checked={selection === "all"}
              indeterminate={selection === "some"}
              onCheckedChange={(checked) => onToggleAll(checked)}
              aria-label={t("inbox.bulk.selectAll")}
            />
          </span>
          <span className={cn(ONE_LINE, "text-sm font-medium tabular-nums")}>
            {t("inbox.bulk.selected", { count })}
          </span>
        </label>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common:cancel")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={
              <Button size="sm" variant="outline" className={ACTION}>
                {t("inbox.bulk.assign")}
                <Icons.ChevronDown aria-hidden />
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-56">
            {currentUserId ? (
              <DropdownMenuItem
                onClick={() => run({ type: "assign", userId: currentUserId })}
              >
                {t("inbox.bulk.assignMe")}
              </DropdownMenuItem>
            ) : null}
            {staff
              .filter((person) => person.userId !== currentUserId)
              .map((person) => (
                <DropdownMenuItem
                  key={person.userId}
                  onClick={() => run({ type: "assign", userId: person.userId })}
                >
                  <span dir="auto" className={ONE_LINE}>
                    {person.name || person.email}
                  </span>
                </DropdownMenuItem>
              ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => run({ type: "assign", userId: null })}
            >
              {t("inbox.bulk.unassign")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {teams.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={disabled}
              render={
                <Button size="sm" variant="outline" className={ACTION}>
                  {t("inbox.bulk.team")}
                  <Icons.ChevronDown aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-56">
              {teams.map((team) => (
                <DropdownMenuItem
                  key={team.id}
                  onClick={() => run({ type: "team", teamId: team.id })}
                >
                  <span dir="auto" className={ONE_LINE}>
                    {team.name}
                  </span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => run({ type: "team", teamId: null })}
              >
                {t("inbox.teams.none")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {labels.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={disabled}
              render={
                <Button size="sm" variant="outline" className={ACTION}>
                  {t("inbox.bulk.label")}
                  <Icons.ChevronDown aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  {t("inbox.bulk.addLabel")}
                </DropdownMenuLabel>
                {labels.map((label) => (
                  <DropdownMenuItem
                    key={label.id}
                    onClick={() =>
                      run({ type: "label_add", labelId: label.id })
                    }
                  >
                    <LabelChip name={label.name} color={label.color} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  {t("inbox.bulk.removeLabel")}
                </DropdownMenuLabel>
                {labels.map((label) => (
                  <DropdownMenuItem
                    key={label.id}
                    onClick={() =>
                      run({ type: "label_remove", labelId: label.id })
                    }
                  >
                    <LabelChip name={label.name} color={label.color} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className={ACTION}
          disabled={disabled}
          onClick={() => run({ type: isResolvedView ? "reopen" : "resolve" })}
        >
          {t(isResolvedView ? "inbox.bulk.reopen" : "inbox.bulk.resolve")}
        </Button>
      </div>
      {tooMany ? (
        <p role="alert" className="text-destructive text-xs">
          {t("inbox.bulk.tooMany", { max: BULK_MAX })}
        </p>
      ) : null}
    </div>
  );
}
