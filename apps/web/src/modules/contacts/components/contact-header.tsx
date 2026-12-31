"use client";

import { useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

import { formatDate } from "~/modules/common/records/format";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { RowMenu } from "~/modules/common/records/row-menu";
import { StatusBadge } from "~/modules/common/records/status-badge";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { EraseContact } from "~/modules/inbox/components/erase-contact";

import { contactLabel } from "../lib/state";
import { CallButton } from "./call-button";
import { CopyLinkItem } from "./copy-link-item";

import type { ContactDetail } from "../lib/types";
import type { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export function BackToContacts({ href }: { href: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <Link
      href={href}
      className="text-muted-foreground hover:text-foreground focus-visible:outline-ring inline-flex min-h-6 items-center gap-1 self-start rounded-sm text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
    >
      <Icons.ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
      {t("contacts.detail.back")}
    </Link>
  );
}

/** The page header: who this is, and the one next step, their latest conversation. */
export function useContactHeader({
  organizationId,
  detail,
  conversationHref,
  isEditing,
  canErase,
  onErased,
}: {
  organizationId: string;
  detail: ContactDetail;
  /** The latest conversation, when there is one. */
  conversationHref: string | undefined;
  /** Save is the filled button while the details are being edited. */
  isEditing: boolean;
  canErase: boolean;
  onErased: () => void;
}): React.ComponentProps<typeof PageHeader> {
  const { t, i18n } = useTranslation("dashboard");
  const name = contactLabel(detail, t("contacts.guest"));
  const phone = detail.phone ?? detail.typedPhone;
  return {
    leading: <PersonAvatar name={detail.name ?? ""} size="lg" />,
    title: <bdi dir="auto">{name}</bdi>,
    description: t("contacts.detail.added", {
      date: formatDate(detail.createdAt, i18n.language),
    }),
    status:
      detail.whatsappStatus === "opted_out" ? (
        <span title={t("contacts.whatsappHint.opted_out")}>
          <StatusBadge tone="danger">
            {t("contacts.whatsappStatus.opted_out")}
          </StatusBadge>
        </span>
      ) : null,
    className: cn(
      "relative",
      // On a phone the menu stands beside the name, as on an agent's page.
      "max-sm:[&_h1]:pe-12 max-sm:[&>div:first-child]:gap-0",
      // A long name takes more lines; the actions stay at the end.
      "sm:[&>div:first-child]:flex-nowrap sm:[&>div:first-child>div:last-child]:shrink-0",
    ),
    actions: (
      <>
        {conversationHref ? (
          <Button
            variant={isEditing ? "outline" : "default"}
            nativeButton={false}
            render={<Link href={conversationHref} />}
            className="max-sm:mt-4 max-sm:flex-1"
          >
            {t("contacts.detail.openConversation")}
          </Button>
        ) : null}
        <CallButton
          phone={phone}
          // With no chat to open, a call is the next step.
          variant={conversationHref || isEditing ? "outline" : "default"}
          className="max-sm:mt-4 max-sm:flex-1"
        />
        <ContactMenu
          organizationId={organizationId}
          detail={detail}
          name={name}
          canErase={canErase}
          onErased={onErased}
        />
      </>
    ),
  };
}

function ContactMenu({
  organizationId,
  detail,
  name,
  canErase,
  onErased,
}: {
  organizationId: string;
  detail: ContactDetail;
  name: string;
  canErase: boolean;
  onErased: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const eraseRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={menuRef} className="max-sm:absolute max-sm:-end-3.5 max-sm:top-0">
      <RowMenu name={name}>
        <CopyLinkItem />
        {canErase ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => eraseRef.current?.click()}
            >
              <Icons.Trash aria-hidden />
              {t("inbox.contact.erase.open")}
            </DropdownMenuItem>
          </>
        ) : null}
      </RowMenu>
      {canErase ? (
        <EraseContact
          organizationId={organizationId}
          contact={detail}
          onErased={onErased}
          // The dialog opens from its own button only, and a menu's items are
          // gone once it closes: this one is out of sight, pressed by the menu.
          trigger={
            <button
              ref={eraseRef}
              type="button"
              tabIndex={-1}
              aria-hidden
              className="sr-only"
              // Closing the dialog comes back here: on to the "..." button.
              onFocus={() =>
                menuRef.current
                  ?.querySelector<HTMLElement>("[aria-haspopup=menu]")
                  ?.focus()
              }
            />
          }
        />
      ) : null}
    </div>
  );
}
