"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { isolate } from "~/modules/common/records/format";

import { inbox } from "../lib/api";
import { useConversationActions } from "../lib/use-conversation-actions";
import { QUIET_MENU, QUIET_TRIGGER } from "./details-parts";

import type { ConversationDetail } from "../lib/types";

const NOBODY = "nobody";

/**
 * Who answers this conversation, and the way to hand it to a teammate. The
 * name shown is always the saved one, so a refused change needs no undo.
 */
export function AssigneePicker({
  organizationId,
  conversation,
  currentUserId,
  readOnly,
}: {
  organizationId: string;
  conversation: Pick<ConversationDetail, "id" | "assignee">;
  currentUserId: string | undefined;
  /** The conversation is answered in another tool. */
  readOnly: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { data } = useQuery(inbox.queries.teams(organizationId));
  const { assign } = useConversationActions({
    organizationId,
    conversationId: conversation.id,
    currentUserId,
  });
  const nameOf = (id: string, name: string) =>
    id === currentUserId
      ? t("inbox.assign.you", { name: isolate(name) })
      : name;

  const assigneeId = conversation.assignee?.id ?? null;
  const current = assigneeId
    ? nameOf(
        assigneeId,
        conversation.assignee?.name || conversation.assignee?.email || "",
      )
    : t("inbox.assign.nobody");
  if (readOnly || !data) return <span dir="auto">{current}</span>;

  const isMe = (id: string) => id === currentUserId;
  const people = data.staff
    .toSorted((a, b) => Number(isMe(b.userId)) - Number(isMe(a.userId)))
    .map((person) => ({
      value: person.userId,
      label: nameOf(person.userId, person.name || person.email),
      online: person.online,
    }));

  return (
    <Select
      items={[...people, { value: NOBODY, label: t("inbox.assign.nobody") }]}
      value={assigneeId ?? NOBODY}
      disabled={assign.isPending}
      onValueChange={(next) => {
        const userId = !next || next === NOBODY ? null : next;
        if (userId === assigneeId) return;
        assign.mutate({
          organizationId,
          conversationId: conversation.id,
          userId,
        });
      }}
    >
      <SelectTrigger
        size="sm"
        className={QUIET_TRIGGER}
        aria-label={t("inbox.contact.assignee")}
      >
        {/* Not looked up in the list: someone who left still has a name. */}
        <SelectValue>
          <span dir="auto">{current}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className={QUIET_MENU}>
        {people.map((person) => (
          <SelectItem key={person.value} value={person.value}>
            <span dir="auto" className="min-w-0 truncate">
              {person.label}
            </span>
            {person.online ? (
              <StatusDot tone="success" className="text-muted-foreground">
                {t("inbox.assign.online")}
              </StatusDot>
            ) : null}
          </SelectItem>
        ))}
        <SelectItem value={NOBODY}>{t("inbox.assign.nobody")}</SelectItem>
      </SelectContent>
    </Select>
  );
}
