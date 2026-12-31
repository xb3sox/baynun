"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { OptionRows } from "@workspace/ui-web/option-rows";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { inbox } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { HandlingStatus } from "./conversation-meta";

/** Refreshes every view a merge, child ticket or status change touches. */
export function useRefreshTickets(organizationId: string) {
  const queryClient = useQueryClient();
  const key = inbox.key(organizationId);
  return () =>
    Promise.all(
      [
        "conversations",
        "conversation",
        "messages",
        "counts",
        "merge-candidates",
      ].map((part) =>
        queryClient.invalidateQueries({ queryKey: [...key, part] }),
      ),
    );
}

/** Opens an internal ticket for the team under this conversation. */
export function ChildTicketDialog({
  organizationId,
  conversationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefreshTickets(organizationId);
  const titleId = useId();
  const noteId = useId();
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const create = useMutation({
    ...inbox.mutations.createChild,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("inbox.tickets.childCreated"), type: "success" });
    },
    // Shown inline; the shared handler would toast it.
    onError: () => undefined,
  });
  const trimmedTitle = title.trim();
  const trimmedNote = note.trim();
  const close = () => {
    create.reset();
    setTitle("");
    setNote("");
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("inbox.tickets.newChild")}</DialogTitle>
          <DialogDescription>
            {t("inbox.tickets.childDescription")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!trimmedTitle || create.isPending) return;
            create.mutate(
              {
                organizationId,
                conversationId,
                title: trimmedTitle,
                ...(trimmedNote ? { note: trimmedNote } : {}),
              },
              { onSuccess: close },
            );
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={titleId}>{t("inbox.tickets.childName")}</Label>
            <Input
              id={titleId}
              dir="auto"
              value={title}
              maxLength={200}
              required
              placeholder={t("inbox.tickets.childNamePlaceholder")}
              onChange={(e) => {
                setTitle(e.target.value);
                create.reset();
              }}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={noteId}>{t("inbox.tickets.childNote")}</Label>
            <Textarea
              id={noteId}
              dir="auto"
              value={note}
              maxLength={4000}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {create.error ? (
            <p role="alert" className="text-destructive text-sm">
              {message(create.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t("inbox.cancel")}
            </Button>
            <Button type="submit" disabled={!trimmedTitle || create.isPending}>
              {t("inbox.tickets.childCreate")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Brings another conversation with the same customer into this one. */
export function MergeDialog({
  organizationId,
  conversationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const message = useErrorMessage();
  const refresh = useRefreshTickets(organizationId);
  const legendId = useId();
  const [sourceId, setSourceId] = useState<string | null>(null);
  const query = useQuery({
    ...inbox.queries.mergeCandidates(organizationId, conversationId),
    enabled: open,
  });
  const candidates = query.data?.conversations ?? [];
  const canMerge = query.isPending || candidates.length > 0;
  const merge = useMutation({
    ...inbox.mutations.merge,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("inbox.tickets.merged"), type: "success" });
    },
    // Shown inline; the shared handler would toast it.
    onError: () => undefined,
  });
  const close = () => {
    merge.reset();
    setSourceId(null);
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)]">
        <DialogHeader>
          <DialogTitle>{t("inbox.tickets.merge")}</DialogTitle>
          <DialogDescription>
            {t("inbox.tickets.mergeDescription")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!sourceId || merge.isPending) return;
            merge.mutate(
              {
                organizationId,
                conversationId,
                sourceConversationId: sourceId,
              },
              { onSuccess: close },
            );
          }}
        >
          {query.isPending ? (
            <div
              role="status"
              aria-label={t("records.loading")}
              className="divide-y rounded-lg border"
            >
              {[32, 48].map((width) => (
                <div key={width} className="flex flex-col gap-2 py-3 ps-10">
                  <Skeleton className="h-4" style={{ width: `${width}%` }} />
                  <Skeleton className="h-3.5 w-3/5" />
                </div>
              ))}
            </div>
          ) : query.isError ? (
            <LoadErrorRow
              title={t("inbox.tickets.candidatesError")}
              retryLabel={t("inbox.retry")}
              onRetry={() => query.refetch()}
            />
          ) : candidates.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("inbox.tickets.mergeEmpty")}
            </p>
          ) : (
            <div className="flex min-h-0 flex-col gap-2">
              <p id={legendId} className="text-sm font-medium">
                {t("inbox.tickets.mergeCandidates")}
              </p>
              <OptionRows
                labelledBy={legendId}
                className="min-h-0 overflow-y-auto"
                value={sourceId}
                onChange={(id) => {
                  setSourceId(id);
                  merge.reset();
                }}
                options={candidates.map((candidate) => {
                  const channel = t(`inbox.channels.${candidate.channel}`);
                  const at = formatDateTime(
                    candidate.lastMessageAt,
                    i18n.language,
                  );
                  return {
                    value: candidate.id,
                    label: <bdi>{candidate.title ?? channel}</bdi>,
                    // Under the title, so a long one keeps the whole width.
                    description: (
                      <span className="flex flex-wrap gap-x-3">
                        <span>
                          {candidate.title ? `${channel} · ${at}` : at}
                        </span>
                        <HandlingStatus status={candidate.status} />
                      </span>
                    ),
                  };
                })}
              />
            </div>
          )}
          {merge.error ? (
            <p role="alert" className="text-destructive text-sm">
              {message(merge.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {canMerge ? t("inbox.cancel") : t("common:close")}
            </Button>
            {canMerge ? (
              <Button type="submit" disabled={!sourceId || merge.isPending}>
                {t("inbox.tickets.mergeConfirm")}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
