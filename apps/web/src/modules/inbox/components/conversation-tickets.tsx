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
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { HandlingStatus } from "./conversation-meta";
import { LabelChip } from "./label-chip";

import type { ConversationDetail } from "../lib/types";

const NO_STATUS = "none";

/** Refreshes every view a merge, child ticket or status change touches. */
function useRefreshTickets(organizationId: string) {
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

/** The workspace-defined status of a conversation (issue #518). */
export function ConversationCustomStatus({
  organizationId,
  conversationId,
  status,
}: {
  organizationId: string;
  conversationId: string;
  status: { id: string; name: string; color: string } | null;
}) {
  const { t } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefreshTickets(organizationId);
  const statusesQuery = useQuery(inbox.queries.customStatuses(organizationId));
  const statuses = statusesQuery.data?.customStatuses ?? [];
  const setStatus = useMutation({
    ...inbox.mutations.setCustomStatus,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("inbox.tickets.statusSet"), type: "success" });
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });

  if (statuses.length === 0) {
    return status ? (
      <LabelChip name={status.name} color={status.color} />
    ) : (
      t("inbox.tickets.statusNone")
    );
  }

  return (
    <Select
      items={[
        { value: NO_STATUS, label: t("inbox.tickets.statusNone") },
        ...statuses.map((row) => ({ value: row.id, label: row.name })),
      ]}
      value={status?.id ?? NO_STATUS}
      disabled={setStatus.isPending}
      onValueChange={(next) => {
        const customStatusId = !next || next === NO_STATUS ? null : next;
        if (customStatusId === (status?.id ?? null)) return;
        setStatus.mutate({ organizationId, conversationId, customStatusId });
      }}
    >
      <SelectTrigger
        size="sm"
        className="w-full"
        aria-label={t("inbox.tickets.status")}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start">
        <SelectItem value={NO_STATUS}>
          {t("inbox.tickets.statusNone")}
        </SelectItem>
        {statuses.map((row) => (
          <SelectItem key={row.id} value={row.id}>
            <LabelChip name={row.name} color={row.color} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Parent, child tickets and merged conversations of the open conversation,
 * with the actions that create them (issue #518).
 */
export function ConversationTickets({
  organizationId,
  organizationSlug,
  conversation,
}: {
  organizationId: string;
  organizationSlug: string;
  conversation: ConversationDetail;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [childOpen, setChildOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const href = (id: string) =>
    pathsConfig.dashboard.organization(organizationSlug).inbox.conversation(id);
  const linkClass = "text-primary underline-offset-4 hover:underline";
  // A child ticket or a merged conversation is not a thread of its own.
  const canBranch =
    !conversation.parentConversationId && !conversation.mergedIntoId;
  const canMerge = canBranch && Boolean(conversation.contact?.id);

  return (
    <section
      aria-label={t("inbox.tickets.heading")}
      className="flex flex-col gap-3 text-sm"
    >
      {conversation.mergedIntoId ? (
        <p role="note" className="flex flex-col gap-1">
          <span>{t("inbox.tickets.mergedInto")}</span>
          <Link href={href(conversation.mergedIntoId)} className={linkClass}>
            {t("inbox.tickets.openMergedInto")}
          </Link>
        </p>
      ) : null}
      {conversation.parentConversationId ? (
        <p role="note" className="flex flex-col gap-1">
          <span>{t("inbox.tickets.parent")}</span>
          <Link
            href={href(conversation.parentConversationId)}
            className={linkClass}
          >
            {t("inbox.tickets.openParent")}
          </Link>
        </p>
      ) : null}

      {conversation.children.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-muted-foreground text-xs">
            {t("inbox.tickets.children")}
          </h3>
          <ul className="flex flex-col gap-1.5">
            {conversation.children.map((child) => (
              <li key={child.id} className="flex items-center gap-2">
                <Link
                  href={href(child.id)}
                  dir="auto"
                  className={`${linkClass} min-w-0 flex-1 truncate`}
                >
                  {child.title ?? t("inbox.tickets.untitled")}
                </Link>
                <HandlingStatus status={child.status} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {conversation.mergedFrom.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-muted-foreground text-xs">
            {t("inbox.tickets.mergedFrom")}
          </h3>
          <ul className="flex flex-col gap-1.5">
            {conversation.mergedFrom.map((source) => (
              <li key={source.id}>
                <Link href={href(source.id)} className={linkClass}>
                  {t(`inbox.channels.${source.channel}`)}
                  {" · "}
                  <time dateTime={source.createdAt}>
                    {formatDateTime(source.createdAt, i18n.language)}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {canBranch ? (
        <div className="flex flex-col">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start px-2"
            onClick={() => setChildOpen(true)}
          >
            <Icons.Plus aria-hidden />
            {t("inbox.tickets.newChild")}
          </Button>
          {canMerge ? (
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start px-2"
              onClick={() => setMergeOpen(true)}
            >
              <Icons.Link2 aria-hidden />
              {t("inbox.tickets.merge")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <ChildTicketDialog
        organizationId={organizationId}
        conversationId={conversation.id}
        open={childOpen}
        onOpenChange={setChildOpen}
      />
      <MergeDialog
        organizationId={organizationId}
        conversationId={conversation.id}
        open={mergeOpen}
        onOpenChange={setMergeOpen}
      />
    </section>
  );
}

function ChildTicketDialog({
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
  const errorId = useId();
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
              aria-invalid={create.error ? true : undefined}
              aria-describedby={create.error ? errorId : undefined}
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
            <p id={errorId} role="alert" className="text-destructive text-sm">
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

function MergeDialog({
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
  const { t, i18n } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefreshTickets(organizationId);
  const groupName = useId();
  const errorId = useId();
  const [sourceId, setSourceId] = useState<string | null>(null);
  const query = useQuery({
    ...inbox.queries.mergeCandidates(organizationId, conversationId),
    enabled: open,
  });
  const candidates = query.data?.conversations ?? [];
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
            <Skeleton className="h-16 w-full" />
          ) : query.isError ? (
            <LoadErrorRow
              title={t("inbox.tickets.candidatesError")}
              retryLabel={t("inbox.retry")}
              onRetry={() => void query.refetch()}
            />
          ) : candidates.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("inbox.tickets.mergeEmpty")}
            </p>
          ) : (
            <fieldset
              className="flex min-h-0 flex-col gap-2 overflow-y-auto"
              aria-describedby={merge.error ? errorId : undefined}
            >
              <legend className="mb-1 text-sm leading-none font-medium">
                {t("inbox.tickets.mergeCandidates")}
              </legend>
              {candidates.map((candidate) => (
                <label
                  key={candidate.id}
                  className="has-checked:border-primary flex items-center gap-3 rounded-md border p-2 text-sm"
                >
                  <input
                    type="radio"
                    name={groupName}
                    value={candidate.id}
                    checked={sourceId === candidate.id}
                    onChange={() => {
                      setSourceId(candidate.id);
                      merge.reset();
                    }}
                    className="accent-primary size-4 shrink-0"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span dir="auto" className="truncate font-medium">
                      {candidate.title ??
                        t(`inbox.channels.${candidate.channel}`)}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {t(`inbox.channels.${candidate.channel}`)}
                      {" · "}
                      <time dateTime={candidate.lastMessageAt}>
                        {formatDateTime(candidate.lastMessageAt, i18n.language)}
                      </time>
                    </span>
                  </span>
                  <HandlingStatus status={candidate.status} />
                </label>
              ))}
            </fieldset>
          )}
          {merge.error ? (
            <p id={errorId} role="alert" className="text-destructive text-sm">
              {message(merge.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t("inbox.cancel")}
            </Button>
            <Button type="submit" disabled={!sourceId || merge.isPending}>
              <Icons.Link2 aria-hidden />
              {t("inbox.tickets.mergeConfirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
