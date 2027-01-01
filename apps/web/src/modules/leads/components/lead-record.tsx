"use client";

import { useEffect, useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  SheetBody,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";

import { pathsConfig } from "~/config/paths";
import { formatDateTime } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { CallButton } from "~/modules/contacts/components/call-button";
import { CopyLinkItem } from "~/modules/contacts/components/copy-link-item";
import { callableNumber } from "~/modules/contacts/lib/state";

import { draftOf, mistakeIn, patchOf } from "../lib/draft";
import { leadLabel, normalizeNotes, notesChanged } from "../lib/state";
import { useLeadUpdate } from "../lib/use-lead-update";
import { LeadControls } from "./lead-controls";
import { LeadFacts, LeadFields } from "./lead-details";

import type { LeadDraft, LeadMistake } from "../lib/draft";
import type { LeadDetail } from "../lib/types";

/** Everything about one lead, and the next step: the chat it came from. */
export function LeadRecord({
  organizationId,
  organizationSlug,
  lead,
  agentName,
  onDirtyChange,
}: {
  organizationId: string;
  organizationSlug: string;
  lead: LeadDetail;
  agentName: (id: string) => string | undefined;
  onDirtyChange: (isDirty: boolean) => void;
}) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const update = useLeadUpdate(organizationId);
  const id = useId();
  const editRef = useRef<HTMLButtonElement>(null);
  const notesRef = useRef<HTMLElement>(null);

  // What the fields opened with, and what is in them now. None: just reading.
  const [edit, setEdit] = useState<{ start: LeadDraft; draft: LeadDraft }>();
  // A new object each time, so that a second Save points at it again.
  const [mistake, setMistake] = useState<{ kind: LeadMistake }>();
  const [notes, setNotes] = useState(lead.notes ?? "");
  // Pick up notes saved elsewhere, but never write over what is being typed.
  const [syncedNotes, setSyncedNotes] = useState(lead.notes);
  if (lead.notes !== syncedNotes) {
    setSyncedNotes(lead.notes);
    if (!notesChanged(notes, syncedNotes)) setNotes(lead.notes ?? "");
  }

  const details = edit ? patchOf(edit.draft, edit.start) : {};
  const hasNewNotes = notesChanged(notes, lead.notes);
  const isDirty = hasNewNotes || Object.keys(details).length > 0;
  useEffect(() => onDirtyChange(isDirty), [isDirty, onDirtyChange]);

  // Saved or cancelled: back to the button it started from.
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !edit) editRef.current?.focus();
    wasEditing.current = Boolean(edit);
  }, [edit]);
  // "Save notes" goes away once they are saved: the notes keep the focus it had.
  const hadNewNotes = useRef(false);
  useEffect(() => {
    const isGone = hadNewNotes.current && !hasNewNotes;
    if (isGone && document.activeElement === document.body) {
      notesRef.current?.focus();
    }
    hadNewNotes.current = hasNewNotes;
  }, [hasNewNotes]);

  const stopEditing = () => {
    setEdit(undefined);
    setMistake(undefined);
  };
  /** While editing, the one Save takes the notes along. */
  const handleSave = () => {
    if (update.isPending) return;
    const found = edit && mistakeIn(edit.draft, edit.start);
    setMistake(found && { kind: found });
    if (found) return;
    if (!isDirty) return stopEditing();
    update.mutate(
      {
        organizationId,
        leadId: lead.id,
        patch: {
          ...details,
          ...(hasNewNotes ? { notes: normalizeNotes(notes) } : {}),
        },
      },
      { onSuccess: stopEditing },
    );
  };

  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const name = leadLabel(lead, t("leads.guest"));
  const { conversationId, contactId } = lead;

  return (
    <>
      <SheetHeader className="[[data-has-close]>&]:pe-26">
        <SheetTitle className="text-base font-semibold">
          <bdi dir="auto">{name}</bdi>
        </SheetTitle>
        <SheetDescription>
          {t(`inbox.channels.${lead.source}`)}
          {" · "}
          <time dateTime={lead.createdAt}>
            {formatDateTime(lead.createdAt, i18n.language)}
          </time>
        </SheetDescription>
        {/* Beside the X, and level with it. */}
        <div className="absolute end-11.5 top-2 md:end-11 md:top-3.5">
          <RowMenu name={name}>
            {contactId ? (
              <DropdownMenuItem
                render={<Link href={paths.contacts.contact(contactId)} />}
              >
                <Icons.UserRound aria-hidden />
                {t("leads.openContact")}
              </DropdownMenuItem>
            ) : null}
            <CopyLinkItem search={`?lead=${encodeURIComponent(lead.id)}`} />
          </RowMenu>
        </div>
      </SheetHeader>
      <SheetBody className="gap-0 pt-0">
        <LeadControls
          organizationId={organizationId}
          lead={lead}
          update={update}
        />
        <form
          noValidate
          id={`${id}-form`}
          onSubmit={(event) => {
            event.preventDefault();
            handleSave();
          }}
        >
          <section
            aria-labelledby={`${id}-details`}
            className="mt-3 flex flex-col gap-1 border-t py-3"
          >
            <div className="flex min-h-8 items-center justify-between gap-4 max-md:min-h-11">
              <h3 id={`${id}-details`} className="text-sm font-semibold">
                {t("contacts.detail.details")}
              </h3>
              {edit ? null : (
                <Button
                  ref={editRef}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground -me-3"
                  aria-describedby={`${id}-details`}
                  onClick={() => {
                    const start = draftOf(lead);
                    setEdit({ start, draft: start });
                  }}
                >
                  {t("common:edit")}
                </Button>
              )}
            </div>
            {edit ? (
              <LeadFields
                draft={edit.draft}
                mistake={mistake}
                isSaving={update.isPending}
                onChange={(patch) => {
                  setMistake(undefined);
                  setEdit({ ...edit, draft: { ...edit.draft, ...patch } });
                }}
              />
            ) : (
              <LeadFacts lead={lead} agent={agentName(lead.agentId)} />
            )}
          </section>
          <section
            ref={notesRef}
            tabIndex={-1}
            aria-labelledby={`${id}-notes-title`}
            className="flex flex-col gap-2 border-t py-4 outline-none"
          >
            <h3 id={`${id}-notes-title`} className="text-sm font-semibold">
              <label htmlFor={`lead-${lead.id}-notes`}>
                {t("leads.fields.notes")}
              </label>
            </h3>
            <Textarea
              id={`lead-${lead.id}-notes`}
              dir="auto"
              rows={3}
              maxLength={4000}
              className="md:text-sm"
              value={notes}
              readOnly={update.isPending}
              placeholder={t("leads.notesPlaceholder")}
              onChange={(event) => setNotes(event.target.value)}
            />
            {hasNewNotes && !edit ? (
              <Button
                type="submit"
                variant="outline"
                className="self-start"
                disabled={update.isPending}
                focusableWhenDisabled
              >
                {update.isPending ? <Spinner /> : null}
                {t("leads.saveNotes")}
              </Button>
            ) : null}
          </section>
        </form>
      </SheetBody>
      {edit || conversationId || callableNumber(lead.phone) ? (
        <SheetFooter className="flex-row border-t max-sm:*:flex-1">
          {edit ? (
            <>
              <Button
                type="submit"
                form={`${id}-form`}
                disabled={update.isPending}
                focusableWhenDisabled
              >
                {update.isPending ? <Spinner /> : null}
                {t("common:save")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={update.isPending}
                onClick={stopEditing}
              >
                {t("common:cancel")}
              </Button>
            </>
          ) : (
            <>
              {conversationId ? (
                <Button
                  nativeButton={false}
                  render={
                    <Link href={paths.inbox.conversation(conversationId)} />
                  }
                >
                  {t("leads.openConversation")}
                </Button>
              ) : null}
              <CallButton
                phone={lead.phone}
                variant={conversationId ? "outline" : "default"}
              />
            </>
          )}
        </SheetFooter>
      ) : null}
    </>
  );
}
