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

import { inbox } from "../lib/api";
import { ONE_LINE } from "../lib/one-line";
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
  const isMe = (id: string) => id === currentUserId;

  const { assignee } = conversation;
  const assigneeId = assignee?.id ?? null;
  const current =
    assignee && assigneeId ? (
      <PersonName
        name={assignee.name || assignee.email}
        isMe={isMe(assigneeId)}
      />
    ) : (
      t("inbox.assign.nobody")
    );
  if (readOnly || !data) return current;

  const people = data.staff
    .toSorted((a, b) => Number(isMe(b.userId)) - Number(isMe(a.userId)))
    .map((person) => ({
      value: person.userId,
      label: person.name || person.email,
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
        <SelectValue>{current}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className={QUIET_MENU}>
        {people.map((person) => (
          <SelectItem key={person.value} value={person.value}>
            <PersonName name={person.label} isMe={isMe(person.value)} />
            {person.online ? (
              <StatusDot
                tone="success"
                className="text-muted-foreground shrink-0"
              >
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

/** The name reads its own way; "(you)" follows it in the page's direction. */
function PersonName({ name, isMe }: { name: string; isMe: boolean }) {
  const { t } = useTranslation("dashboard");
  return (
    <span className="flex min-w-0">
      <bdi title={name} className={ONE_LINE}>
        {name}
      </bdi>
      {isMe ? (
        <span className="shrink-0 whitespace-pre">
          {` ${t("inbox.assign.you")}`}
        </span>
      ) : null}
    </span>
  );
}
