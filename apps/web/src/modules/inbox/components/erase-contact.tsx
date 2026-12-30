"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { TypedConfirmDialog } from "~/modules/common/typed-confirm/typed-confirm-dialog";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import {
  privacy,
  privacyAccess,
  privacyErrorKey,
} from "~/modules/organization/lib/privacy";

import { inbox } from "../lib/api";

interface EraseContactSubject {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
}

/**
 * Erases one contact with all of its conversations, leads and appointments
 * (issue #76). Owners and admins only, as the API allows; hidden from
 * members. The person types the contact's name (or phone, or email) first.
 */
export function EraseContact({
  organizationId,
  contact,
  onErased,
  trigger,
}: {
  organizationId: string;
  contact: EraseContactSubject;
  /** Where to go once the contact is gone. By default, back to the inbox. */
  onErased?: () => void;
  /** The button that opens the dialog, in place of the panel's own. */
  trigger?: React.ReactElement;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization, activeMember } = useActiveOrganization();
  const router = useLocaleRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const erase = useMutation({
    ...privacy.mutations.eraseContact,
    onSuccess: async ({ erased }) => {
      toast.add({
        title: t("inbox.contact.erase.done"),
        description: erased
          ? t("inbox.contact.erase.doneCounts", {
              conversations: erased.conversations,
              leads: erased.leads,
              appointments: erased.appointments,
            })
          : t("inbox.contact.erase.alreadyErased"),
        type: "success",
      });
      setOpen(false);
      // This conversation is gone: leave it, and refresh the list and counts
      // only (refetching the open thread now would just 404).
      if (onErased) {
        onErased();
      } else if (activeOrganization) {
        router.replace(
          pathsConfig.dashboard.organization(activeOrganization.slug).inbox
            .index,
        );
      }
      const key = inbox.key(organizationId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [...key, "conversations"] }),
        queryClient.invalidateQueries({ queryKey: [...key, "counts"] }),
      ]);
    },
  });

  if (!privacyAccess(activeMember?.role).canEraseContact) return null;

  const phrase =
    [contact.name, contact.phone, contact.email].find((value) =>
      value?.trim(),
    ) ?? "";

  return (
    <TypedConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) erase.reset();
        setOpen(next);
      }}
      trigger={
        trigger ?? (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive w-full justify-start px-2"
          >
            <Icons.Trash aria-hidden />
            {t("inbox.contact.erase.open")}
          </Button>
        )
      }
      title={t("inbox.contact.erase.title")}
      description={t("inbox.contact.erase.description")}
      phrase={phrase}
      confirmLabel={t("inbox.contact.erase.confirm")}
      pending={erase.isPending}
      error={
        erase.error
          ? t(`inbox.contact.erase.errors.${privacyErrorKey(erase.error)}`)
          : null
      }
      onConfirm={() => erase.mutate({ organizationId, contactId: contact.id })}
    />
  );
}
