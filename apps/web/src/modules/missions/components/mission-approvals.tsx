"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import { RecordLink } from "@workspace/ui-web/record-list";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { ContactSection } from "~/modules/contacts/components/contact-section";

import { missions } from "../lib/api";
import { useMissionErrorText } from "../lib/use-mission-error";
import { MISSION_CONTACTS_ID } from "./mission-contacts";
import { MISSION_QUEUE } from "./mission-layout";
import { SentMessage } from "./setup/message-preview";

import type { MissionContact } from "../lib/api";

/** The API keeps text drafts to this length (`MAX_DRAFT_CHARS`). */
const MAX_DRAFT_CHARS = 1000;

/** More than this at once hides the contacts below; one answered, one joins. */
const SHOWN = 5;

interface QueueProps {
  organizationId: string;
  missionId: string;
  contactHref: (contactId: string) => string;
  conversationHref: (conversationId: string) => string;
}

/** Messages that wait for a person. Nothing waiting: no section. */
export function ApprovalQueue({
  waiting,
  ...props
}: QueueProps & {
  /** The mission's own count, for the place they load into. */
  waiting: number;
}) {
  const { t } = useTranslation("dashboard");
  const { organizationId, missionId } = props;
  const query = useQuery(
    missions.queries.contacts(organizationId, missionId, "awaiting_approval"),
  );
  const list = useRef<HTMLUListElement>(null);
  const [isAll, setIsAll] = useState(false);
  const drafts = query.data ?? [];

  const focusDraft = (draftId: string | undefined) => {
    const item = draftId
      ? list.current?.querySelector<HTMLElement>(
          `[data-draft-id="${CSS.escape(draftId)}"]`,
        )
      : undefined;
    (item ?? document.getElementById(MISSION_CONTACTS_ID))?.focus();
  };
  /** An answered draft leaves the list: the focus goes to the next one. */
  const handleAnswered = (draftId: string) => {
    const index = drafts.findIndex(({ id }) => id === draftId);
    focusDraft((drafts[index + 1] ?? drafts[index - 1])?.id);
  };

  if (query.isPending ? waiting === 0 : query.data && drafts.length === 0) {
    return null;
  }
  return (
    <ContactSection
      className={MISSION_QUEUE}
      title={t("missions.queue.title")}
      count={drafts.length || undefined}
    >
      <p className="text-muted-foreground text-sm">
        {t("missions.queue.help")}
      </p>
      {query.isPending ? (
        <div role="status" className="mt-3">
          <span className="sr-only">{t("records.loading")}</span>
          <Bone className="h-36 rounded-xl" />
        </div>
      ) : query.data ? (
        <ul ref={list} className="mt-3 flex flex-col gap-3">
          {(isAll ? drafts : drafts.slice(0, SHOWN)).map((draft) => (
            <DraftItem
              key={draft.id}
              {...props}
              draft={draft}
              onAnswered={() => handleAnswered(draft.id)}
            />
          ))}
          {!isAll && drafts.length > SHOWN ? (
            <li>
              <Button
                type="button"
                variant="ghost"
                className="max-md:w-full md:-ms-4"
                onClick={() => {
                  const first = drafts[SHOWN];
                  setIsAll(true);
                  requestAnimationFrame(() => focusDraft(first?.id));
                }}
              >
                {t("missions.queue.showAll", { count: drafts.length })}
              </Button>
            </li>
          ) : null}
        </ul>
      ) : (
        <div className="mt-3">
          <LoadErrorRow
            title={t("missions.queue.loadError")}
            retryLabel={t("records.retry")}
            onRetry={() => query.refetch()}
          />
        </div>
      )}
    </ContactSection>
  );
}

function DraftItem({
  organizationId,
  missionId,
  contactHref,
  conversationHref,
  draft,
  onAnswered,
}: QueueProps & {
  draft: MissionContact;
  onAnswered: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useMissionErrorText();
  const [isEditing, setIsEditing] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);
  const target = { organizationId, missionId, missionContactId: draft.id };

  /** The draft may be gone after either answer, also one that was refused. */
  const settled = {
    onError: (error: unknown) => {
      toast.add({ title: errorText(error), type: "error" });
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: missions.queries.all(organizationId),
      }),
  };
  const approve = useMutation({
    ...missions.mutations.approve,
    ...settled,
    onSuccess: () => {
      toast.add({ title: t("missions.queue.approved"), type: "success" });
      onAnswered();
    },
  });
  const reject = useMutation({
    ...missions.mutations.reject,
    ...settled,
    onSuccess: () => {
      toast.add({ title: t("missions.queue.rejected"), type: "success" });
      onAnswered();
    },
  });
  const isBusy = approve.isPending || reject.isPending;
  const name = draft.contactName ?? t("contacts.guest");
  const text = draft.draftText;

  return (
    <li
      data-draft-id={draft.id}
      tabIndex={-1}
      aria-label={name}
      className="bg-card focus-visible:outline-ring flex scroll-mt-24 flex-col gap-3 rounded-xl border p-4 text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid"
    >
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <RecordLink
            dir="auto"
            title={name}
            className="w-fit after:hidden hover:underline max-md:-my-3 max-md:py-3"
            render={<Link href={contactHref(draft.contactId)} />}
          >
            {name}
          </RecordLink>
          <span className="text-muted-foreground shrink-0 text-[0.8125rem]">
            {t(
              draft.draftKind === "template"
                ? "missions.queue.kindTemplate"
                : "missions.queue.kindText",
            )}
          </span>
        </div>
        {/* What was said before decides whether these words fit. */}
        {draft.conversationId ? (
          <Link
            href={conversationHref(draft.conversationId)}
            aria-label={`${t("missions.contacts.openThread")}: ${name}`}
            className="text-primary focus-visible:outline-ring shrink-0 rounded-sm text-[0.8125rem] font-medium underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:-my-3 max-md:py-3"
          >
            {t("missions.contacts.openThread")}
          </Link>
        ) : null}
      </div>
      {isEditing ? (
        <DraftForm
          id={`draft-${draft.id}`}
          initial={text ?? ""}
          isBusy={isBusy}
          onCancel={() => setIsEditing(false)}
          onApprove={(edited) => approve.mutate({ ...target, text: edited })}
        />
      ) : (
        <>
          {text ? <SentMessage text={text} /> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="max-md:flex-1"
              disabled={isBusy}
              onClick={() => approve.mutate(target)}
            >
              {approve.isPending ? <Spinner /> : <Icons.Check aria-hidden />}
              {t("missions.queue.approve")}
            </Button>
            {draft.draftKind === "text" ? (
              <Button
                type="button"
                variant="ghost"
                disabled={isBusy}
                onClick={() => setIsEditing(true)}
              >
                {t("missions.queue.edit")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              disabled={isBusy}
              onClick={() => setIsRejecting(true)}
            >
              {t("missions.queue.reject")}
            </Button>
          </div>
        </>
      )}
      <ConfirmDialog
        open={isRejecting}
        onOpenChange={setIsRejecting}
        title={t("missions.queue.rejectTitle")}
        description={t("missions.queue.rejectBody")}
        confirmLabel={t("missions.queue.rejectConfirm")}
        destructive
        onConfirm={() => reject.mutate(target)}
      />
    </li>
  );
}

/** Editing is approving: the changed words go out as they stand. */
function DraftForm({
  id,
  initial,
  isBusy,
  onCancel,
  onApprove,
}: {
  id: string;
  initial: string;
  isBusy: boolean;
  onCancel: () => void;
  onApprove: (text: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const [text, setText] = useState(initial);
  const field = useRef<HTMLTextAreaElement>(null);
  const trimmed = text.trim();

  // Edit was pressed to type: the button that had the focus is gone.
  useEffect(() => field.current?.focus(), []);

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{t("missions.queue.editLabel")}</Label>
      <Textarea
        ref={field}
        id={id}
        dir="auto"
        rows={4}
        maxLength={MAX_DRAFT_CHARS}
        className="md:text-sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          type="button"
          disabled={isBusy || !trimmed}
          onClick={() => onApprove(trimmed)}
        >
          {isBusy ? <Spinner /> : null}
          {t("missions.queue.approveEdited")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={isBusy}
          onClick={onCancel}
        >
          {t("records.cancel")}
        </Button>
      </div>
    </div>
  );
}
