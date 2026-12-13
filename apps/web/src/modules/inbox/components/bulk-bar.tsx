"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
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
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { LabelChip } from "./label-chip";

import type { BulkAction } from "../lib/api";
import type { SelectionState } from "../lib/bulk";

/**
 * Actions for the conversations checked in the list (issue #517): assign to
 * a person or team, add or remove a label, resolve, reopen. The server
 * checks each conversation and writes each change to the audit log; the
 * toast says how many were updated and skipped.
 */
export function BulkBar({
  organizationId,
  currentUserId,
  selectedIds,
  selection,
  onToggleAll,
  onDone,
}: {
  organizationId: string;
  currentUserId: string | undefined;
  /** Selected conversations the list shows, in list order. */
  selectedIds: string[];
  selection: SelectionState;
  onToggleAll: (checked: boolean) => void;
  /** Called after a request, so the selection can be cleared. */
  onDone: () => void;
}) {
  const { t } = useTranslation("dashboard");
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

  const count = selectedIds.length;
  const tooMany = count > BULK_MAX;
  const disabled = count === 0 || tooMany || bulk.isPending;
  const run = (action: BulkAction) =>
    bulk.mutate({ organizationId, conversationIds: selectedIds, action });

  return (
    <div
      role="toolbar"
      aria-label={t("inbox.bulk.barLabel")}
      className="bg-muted/40 flex flex-col gap-2 border-b px-3 py-2"
    >
      <div className="flex items-center gap-2">
        <Checkbox
          checked={selection === "all"}
          indeterminate={selection === "some"}
          onCheckedChange={(checked) => onToggleAll(checked)}
          aria-label={t("inbox.bulk.selectAll")}
        />
        <span className="text-sm tabular-nums">
          {t("inbox.bulk.selected", { count })}
        </span>
      </div>
      {tooMany ? (
        <p role="alert" className="text-destructive text-xs">
          {t("inbox.bulk.tooMany", { max: BULK_MAX })}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={
              <Button size="sm" variant="outline">
                <Icons.UserCheck aria-hidden />
                {t("inbox.bulk.assign")}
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
                  <span dir="auto" className="truncate">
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
                <Button size="sm" variant="outline">
                  <Icons.UsersRound aria-hidden />
                  {t("inbox.bulk.team")}
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-56">
              {teams.map((team) => (
                <DropdownMenuItem
                  key={team.id}
                  onClick={() => run({ type: "team", teamId: team.id })}
                >
                  <span dir="auto" className="truncate">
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
                <Button size="sm" variant="outline">
                  <Icons.Tag aria-hidden />
                  {t("inbox.bulk.label")}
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
          disabled={disabled}
          onClick={() => run({ type: "resolve" })}
        >
          <Icons.CircleCheck aria-hidden />
          {t("inbox.bulk.resolve")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => run({ type: "reopen" })}
        >
          <Icons.Undo2 aria-hidden />
          {t("inbox.bulk.reopen")}
        </Button>
      </div>
    </div>
  );
}
