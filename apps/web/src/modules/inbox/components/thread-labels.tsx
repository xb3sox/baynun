"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { inbox } from "../lib/api";
import { useInboxMutations } from "../lib/use-inbox-mutations";
import { LabelChip } from "./label-chip";
import { ManageLabelsDialog } from "./manage-labels-dialog";

import type { ConversationSummary } from "../lib/types";

/** The conversation's labels, with a popover to add or remove them. */
export function ThreadLabels({
  organizationId,
  conversation,
  canManage,
}: {
  organizationId: string;
  conversation: Pick<ConversationSummary, "id" | "labels">;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [open, setOpen] = useState(false);

  return (
    <div
      role="group"
      aria-label={t("inbox.labels.heading")}
      className="flex flex-wrap items-center gap-1.5"
    >
      {conversation.labels.map((label) => (
        <LabelChip key={label.id} name={label.name} color={label.color} />
      ))}
      <LabelPicker
        organizationId={organizationId}
        conversation={conversation}
        canManage={canManage}
        open={open}
        onOpenChange={setOpen}
      >
        {conversation.labels.length === 0 ? (
          // Reads as a plain value, like the empty selects around it, with
          // the same plus that follows the labels once there are some.
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                className="-mx-2 -my-1 px-2 font-normal max-md:-my-2.5"
              />
            }
          >
            {/* Visible text first, then the action (label-in-name). */}
            {t("inbox.labels.none")}
            <span className="sr-only">, {t("inbox.labels.edit")}</span>
            <Icons.Plus aria-hidden className="text-muted-foreground" />
          </PopoverTrigger>
        ) : (
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground -my-1 max-md:-my-2.5"
                aria-label={t("inbox.labels.edit")}
              />
            }
          >
            <Icons.Plus aria-hidden />
          </PopoverTrigger>
        )}
      </LabelPicker>
    </div>
  );
}

/**
 * The popover that adds and removes labels: under its trigger (`children`),
 * or under the `anchor` that opened it, which then gets the focus back.
 * Without a trigger there is no place in the page for Tab to go on from, so
 * the anchored one keeps the focus inside and has a Close button.
 */
export function LabelPicker({
  organizationId,
  conversation,
  canManage,
  open,
  onOpenChange,
  anchor,
  children,
}: {
  organizationId: string;
  conversation: Pick<ConversationSummary, "id" | "labels">;
  canManage: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor?: React.RefObject<HTMLElement | null>;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const pickerId = useId();
  const [manageOpen, setManageOpen] = useState(false);
  const labelsQuery = useQuery({
    ...inbox.queries.labels(organizationId),
    enabled: open,
  });
  const { addLabel, removeLabel } = useInboxMutations(organizationId);
  const applied = new Set(conversation.labels.map((label) => label.id));
  const busy = addLabel.isPending || removeLabel.isPending;
  const labels = labelsQuery.data?.labels ?? [];

  const toggle = (labelId: string, checked: boolean) => {
    const variables = {
      organizationId,
      conversationId: conversation.id,
      labelId,
    };
    if (checked) addLabel.mutate(variables);
    else removeLabel.mutate(variables);
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={onOpenChange}
        modal={anchor ? "trap-focus" : false}
      >
        {children}
        <PopoverContent
          align={anchor ? "end" : "start"}
          anchor={anchor}
          finalFocus={anchor}
          className="w-64 gap-3 p-3"
        >
          <PopoverTitle>{t("inbox.labels.pickerTitle")}</PopoverTitle>
          {labelsQuery.isPending ? (
            <div role="status" aria-label={t("inbox.labels.heading")}>
              <Skeleton className="h-9 w-full" />
            </div>
          ) : labelsQuery.isError ? (
            <div className="flex items-center justify-between gap-2 text-sm">
              <div className="flex flex-col gap-0.5">
                <span>{t("inbox.labels.loadError")}</span>
                <span className="text-muted-foreground">
                  {t("loadError.fix")}
                </span>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void labelsQuery.refetch()}
              >
                {t("inbox.retry")}
              </Button>
            </div>
          ) : labels.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("inbox.labels.emptyWorkspace")}{" "}
              {canManage
                ? t("inbox.labels.emptyAdminHint")
                : t("inbox.labels.emptyMemberHint")}
            </p>
          ) : (
            <ul className="flex max-h-60 flex-col overflow-y-auto">
              {labels.map((label) => (
                <li key={label.id}>
                  <label
                    htmlFor={`${pickerId}-${label.id}`}
                    className="hover:bg-accent flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-1 max-md:min-h-11"
                  >
                    <Checkbox
                      id={`${pickerId}-${label.id}`}
                      checked={applied.has(label.id)}
                      disabled={busy}
                      onCheckedChange={(checked) => toggle(label.id, checked)}
                    />
                    <LabelChip name={label.name} color={label.color} />
                  </label>
                </li>
              ))}
            </ul>
          )}
          {canManage ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                setManageOpen(true);
              }}
            >
              {t("inbox.labels.manage")}
            </Button>
          ) : null}
          {anchor ? (
            <PopoverClose render={<Button variant="ghost" size="sm" />}>
              {t("common:close")}
            </PopoverClose>
          ) : null}
        </PopoverContent>
      </Popover>
      {canManage ? (
        <ManageLabelsDialog
          organizationId={organizationId}
          open={manageOpen}
          onOpenChange={setManageOpen}
        />
      ) : null}
    </>
  );
}
