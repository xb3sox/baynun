"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDate, isolate } from "~/modules/common/records/format";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { contacts } from "../lib/api";
import { contactLabel } from "../lib/state";
import { useContactError } from "../lib/use-contact-error";
import { ContactLines } from "./contact-lines";

import type { ContactDuplicate } from "../lib/types";

/**
 * One line when someone else looks like the same person. Reviewing opens a
 * sheet; only an admin can merge, and is asked first: it cannot be undone.
 */
export function ContactDuplicates({
  organizationId,
  contactId,
  contact,
  isAdmin,
  hrefFor,
}: {
  organizationId: string;
  contactId: string;
  /** The one on the page: a merge keeps it. */
  contact: Parameters<typeof contactLabel>[0];
  isAdmin: boolean;
  hrefFor: (contactId: string) => string;
}) {
  const { t } = useTranslation("dashboard");
  const [isOpen, setIsOpen] = useState(false);
  const duplicates = useQuery(
    contacts.queries.duplicates(organizationId, contactId),
  );
  const rows = duplicates.data ?? [];
  const kept = contactLabel(contact, t("contacts.guest"));
  // Merging the last one closes the sheet, then takes the line away.
  if (rows.length === 0) return null;

  return (
    <>
      <div className="text-muted-foreground -my-2 flex items-center gap-2 text-sm">
        <Icons.UsersRound aria-hidden className="size-4 shrink-0" />
        <p className="min-w-0 text-pretty">
          {t("contacts.detail.duplicatesNotice", { count: rows.length })}
        </p>
        <Button
          type="button"
          variant="link"
          aria-haspopup="dialog"
          onClick={() => setIsOpen(true)}
        >
          {t("contacts.detail.review")}
        </Button>
      </div>
      <Sheet open={isOpen} onOpenChange={setIsOpen}>
        <SheetContent size="sm">
          <SheetHeader>
            <SheetTitle className="text-base font-semibold">
              {t("contacts.detail.duplicates")}
            </SheetTitle>
            <SheetDescription className="text-pretty">
              {t(
                isAdmin
                  ? "contacts.detail.duplicatesHint"
                  : "contacts.detail.duplicatesHintMember",
              )}
            </SheetDescription>
            {isAdmin ? (
              <p className="pt-1 text-sm font-medium wrap-anywhere">
                {t("contacts.detail.duplicatesKeep", { name: isolate(kept) })}
              </p>
            ) : null}
          </SheetHeader>
          <SheetBody className="pb-6">
            <ul className="divide-y">
              {rows.map((row) => (
                <DuplicateRow
                  key={row.id}
                  organizationId={organizationId}
                  contactId={contactId}
                  kept={kept}
                  row={row}
                  href={hrefFor(row.id)}
                  canMerge={isAdmin}
                  onMerged={() => {
                    if (rows.length === 1) setIsOpen(false);
                  }}
                />
              ))}
            </ul>
          </SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}

function DuplicateRow({
  organizationId,
  contactId,
  kept,
  row,
  href,
  canMerge,
  onMerged,
}: {
  organizationId: string;
  contactId: string;
  /** The name of the contact that stays. */
  kept: string;
  row: ContactDuplicate;
  href: string;
  canMerge: boolean;
  onMerged: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const [isAsking, setIsAsking] = useState(false);
  const name = contactLabel(row, t("contacts.guest"));
  const merge = useMutation({
    ...contacts.mutations.merge,
    onSuccess: async () => {
      setIsAsking(false);
      onMerged();
      toast.add({ title: t("contacts.detail.merged"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.key(organizationId),
      });
    },
    // The dialog says it.
    onError: () => undefined,
  });

  return (
    <li className="flex items-start gap-3 py-4 first:pt-0">
      <PersonAvatar name={row.name ?? ""} />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Link
            href={href}
            className="focus-visible:outline-ring w-fit rounded-sm font-medium wrap-anywhere underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:-my-2.5 max-md:py-2.5"
          >
            <bdi dir="auto">{name}</bdi>
          </Link>
          <ContactLines {...row} />
          <p className="text-muted-foreground text-[0.8125rem]">
            {t("contacts.detail.added", {
              date: formatDate(row.createdAt, i18n.language),
            })}
          </p>
        </div>
        {canMerge ? (
          <div className="flex">
            <ConfirmDialog
              open={isAsking}
              onOpenChange={(open) => {
                if (!open) merge.reset();
                setIsAsking(open);
              }}
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={t("contacts.detail.mergeNamed", { name })}
                >
                  {t("contacts.detail.mergeConfirm")}
                </Button>
              }
              title={t("contacts.detail.mergeTitle")}
              description={t("contacts.detail.mergeDescription", {
                name: isolate(name),
                kept: isolate(kept),
              })}
              confirmLabel={t("contacts.detail.mergeConfirm")}
              destructive
              keepOpen
              pending={merge.isPending}
              error={merge.error ? contactError(merge.error) : null}
              onConfirm={() =>
                merge.mutate({
                  organizationId,
                  contactId,
                  sourceContactId: row.id,
                })
              }
            />
          </div>
        ) : null}
      </div>
    </li>
  );
}
