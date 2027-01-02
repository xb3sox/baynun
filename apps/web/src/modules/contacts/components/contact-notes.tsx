"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import { formatDateTime } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { contacts } from "../lib/api";
import { useContactError } from "../lib/use-contact-error";
import { ContactRows, ContactSection, ROW_MENU } from "./contact-section";

import type { ContactDetail } from "../lib/types";

const NOTE_MAX = 4000;

/** What the team wrote about this contact, newest first. */
export function ContactNotes({
  organizationId,
  detail,
  userId,
  isAdmin,
}: {
  organizationId: string;
  detail: ContactDetail;
  userId: string | undefined;
  isAdmin: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const sectionRef = useRef<HTMLElement>(null);
  const focusSection = () => sectionRef.current?.focus();
  return (
    <ContactSection
      ref={sectionRef}
      id="contact-notes"
      title={t("contacts.detail.notes")}
      // Without notes the box below says enough.
      count={detail.notes.length || undefined}
    >
      <NoteForm
        organizationId={organizationId}
        contactId={detail.id}
        onAdded={focusSection}
      />
      {detail.notes.length > 0 ? (
        <ContactRows>
          {detail.notes.map((note) => (
            <NoteRow
              key={note.id}
              organizationId={organizationId}
              contactId={detail.id}
              note={note}
              // The author, and admins, as the API allows.
              canDelete={isAdmin || (!!userId && note.authorUserId === userId)}
              onDeleted={focusSection}
            />
          ))}
        </ContactRows>
      ) : null}
    </ContactSection>
  );
}

/** One line until something is written; the button comes with the words. */
function NoteForm({
  organizationId,
  contactId,
  onAdded,
}: {
  organizationId: string;
  contactId: string;
  onAdded: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const [body, setBody] = useState("");
  const id = useId();
  const hasText = body.trim() !== "";
  const add = useMutation({
    ...contacts.mutations.addNote,
    onSuccess: async () => {
      setBody("");
      onAdded();
      toast.add({ title: t("contacts.detail.noteAdded"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.queries.detail(organizationId, contactId).queryKey,
      });
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });

  return (
    <form
      className="mt-1 flex flex-col gap-2 pb-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (hasText && !add.isPending) {
          add.mutate({ organizationId, contactId, body: body.trim() });
        }
      }}
    >
      <Label htmlFor={id} className="sr-only">
        {t("contacts.detail.notePlaceholder")}
      </Label>
      <Textarea
        id={id}
        dir="auto"
        rows={1}
        maxLength={NOTE_MAX}
        value={body}
        placeholder={t("contacts.detail.notePlaceholder")}
        aria-describedby={hasText ? `${id}-hint` : undefined}
        readOnly={add.isPending}
        onChange={(event) => setBody(event.target.value)}
        className="min-h-9 resize-none py-1.5 max-md:min-h-11 max-md:py-2.5 md:text-sm"
      />
      {hasText ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p
            id={`${id}-hint`}
            className="text-muted-foreground text-[0.8125rem]"
          >
            {t("contacts.detail.notesHint")}
          </p>
          <Button
            type="submit"
            variant="outline"
            disabled={add.isPending}
            focusableWhenDisabled
          >
            {add.isPending ? <Spinner /> : null}
            {t("contacts.detail.addNote")}
          </Button>
        </div>
      ) : null}
      <LeaveGuard isDirty={hasText} />
    </form>
  );
}

function NoteRow({
  organizationId,
  contactId,
  note,
  canDelete,
  onDeleted,
}: {
  organizationId: string;
  contactId: string;
  note: ContactDetail["notes"][number];
  canDelete: boolean;
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const [isAsking, setIsAsking] = useState(false);
  const remove = useMutation({
    ...contacts.mutations.deleteNote,
    onSuccess: async () => {
      setIsAsking(false);
      toast.add({ title: t("contacts.detail.noteDeleted"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.queries.detail(organizationId, contactId).queryKey,
      });
      onDeleted();
    },
    // The dialog says it.
    onError: () => undefined,
  });

  return (
    <li className="flex items-start gap-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p dir="auto" className="text-sm wrap-anywhere whitespace-pre-wrap">
          {note.body}
        </p>
        <p className="text-muted-foreground text-[0.8125rem]">
          <bdi>{note.authorName ?? t("contacts.detail.formerMember")}</bdi>
          {" · "}
          <time
            dateTime={note.createdAt}
            title={formatDateTime(note.createdAt, i18n.language)}
          >
            {formatRelativeTime(note.createdAt, i18n.language)}
          </time>
        </p>
      </div>
      {canDelete ? (
        // Level with the first line of the note.
        <div className={cn(ROW_MENU, "-my-1.5 max-md:-my-3")}>
          <RowMenu name={note.body.slice(0, 40)}>
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setIsAsking(true)}
            >
              <Icons.Trash aria-hidden />
              {t("contacts.detail.deleteNote")}
            </DropdownMenuItem>
          </RowMenu>
          <ConfirmDialog
            open={isAsking}
            onOpenChange={(open) => {
              if (!open) remove.reset();
              setIsAsking(open);
            }}
            title={t("contacts.detail.deleteNoteTitle")}
            description={t("contacts.detail.deleteNoteBody")}
            confirmLabel={t("contacts.detail.deleteNote")}
            destructive
            keepOpen
            pending={remove.isPending}
            error={remove.error ? contactError(remove.error) : null}
            onConfirm={() =>
              remove.mutate({ organizationId, contactId, noteId: note.id })
            }
          />
        </div>
      ) : null}
    </li>
  );
}
