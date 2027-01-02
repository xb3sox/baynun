"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDateTime } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { contacts } from "../lib/api";
import { useContactError } from "../lib/use-contact-error";
import { ContactRows, ContactSection, ROW_MENU } from "./contact-section";

import type { ContactDetail } from "../lib/types";

type Memory = ContactDetail["memory"][number];

/**
 * What the agent remembers from this contact's earlier conversations (issue
 * #603). An admin or the owner can make it forget one entry, or all of them.
 */
export function ContactMemory({
  organizationId,
  detail,
  isAdmin,
}: {
  organizationId: string;
  detail: ContactDetail;
  isAdmin: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const sectionRef = useRef<HTMLElement>(null);
  /** The entry the person asked to forget, or all of them. */
  const [asking, setAsking] = useState<Memory | "all" | undefined>();
  // Keeps its words while the dialog fades out.
  const [asked, setAsked] = useState<Memory | "all">("all");
  // After the last entry the heading stays, to show that it is empty now.
  const [hasForgotten, setHasForgotten] = useState(false);
  const ask = (next: Memory | "all") => {
    setAsked(next);
    setAsking(next);
  };

  const contactId = detail.id;
  const settled = {
    onSuccess: async () => {
      setAsking(undefined);
      setHasForgotten(true);
      toast.add({ title: t("contacts.detail.memoryDeleted"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.queries.detail(organizationId, contactId).queryKey,
      });
      sectionRef.current?.focus();
    },
    // The dialog says it.
    onError: () => undefined,
  };
  const forget = useMutation({
    ...contacts.mutations.deleteMemory,
    ...settled,
  });
  const forgetAll = useMutation({
    ...contacts.mutations.deleteAllMemory,
    ...settled,
  });
  const error = forget.error ?? forgetAll.error;
  const isAll = asked === "all";

  if (detail.memory.length === 0 && !hasForgotten) return null;

  return (
    <ContactSection
      ref={sectionRef}
      id="contact-memory"
      title={t("contacts.detail.memory")}
      count={detail.memory.length === 0 ? 0 : undefined}
      action={
        isAdmin && detail.memory.length > 1 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-me-3"
            onClick={() => ask("all")}
          >
            {t("contacts.detail.forgetAll")}
          </Button>
        ) : null
      }
    >
      <ContactRows>
        {detail.memory.map((item) => (
          <MemoryRow
            key={item.id}
            item={item}
            onForget={isAdmin ? () => ask(item) : undefined}
          />
        ))}
      </ContactRows>
      <ConfirmDialog
        open={asking !== undefined}
        onOpenChange={(open) => {
          if (open) return;
          forget.reset();
          forgetAll.reset();
          setAsking(undefined);
        }}
        title={t(
          isAll
            ? "contacts.detail.forgetAllTitle"
            : "contacts.detail.forgetTitle",
        )}
        description={t(
          isAll
            ? "contacts.detail.forgetAllBody"
            : "contacts.detail.forgetBody",
        )}
        confirmLabel={t(
          isAll ? "contacts.detail.forgetAll" : "contacts.detail.deleteMemory",
        )}
        destructive
        keepOpen
        pending={forget.isPending || forgetAll.isPending}
        error={error ? contactError(error) : null}
        onConfirm={() => {
          if (asked === "all") {
            forgetAll.mutate({ organizationId, contactId });
          } else {
            forget.mutate({ organizationId, contactId, memoryId: asked.id });
          }
        }}
      />
    </ContactSection>
  );
}

function MemoryRow({
  item,
  onForget,
}: {
  item: Memory;
  /** Missing for members. */
  onForget: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const lines = [
    { label: t("contacts.detail.memoryHappened"), value: item.happened },
    { label: t("contacts.detail.memoryWhy"), value: item.why },
    { label: t("contacts.detail.memoryNextStep"), value: item.nextStep },
  ].filter(({ value }) => value?.trim());
  return (
    <li className="flex items-start gap-4 py-2">
      <div className="min-w-0 flex-1">
        <DetailList>
          {lines.map(({ label, value }) => (
            <DetailRow key={label} label={label} className="min-h-0 py-1">
              <span dir="auto" className="block">
                {value}
              </span>
            </DetailRow>
          ))}
        </DetailList>
        <time
          dateTime={item.updatedAt}
          title={formatDateTime(item.updatedAt, i18n.language)}
          className="text-muted-foreground block py-1 text-[0.8125rem]"
        >
          {formatRelativeTime(item.updatedAt, i18n.language)}
        </time>
      </div>
      {onForget ? (
        <div className={cn(ROW_MENU, "max-md:-mt-1.5")}>
          <RowMenu name={(item.happened ?? "").slice(0, 40)}>
            <DropdownMenuItem variant="destructive" onClick={onForget}>
              <Icons.Trash aria-hidden />
              {t("contacts.detail.deleteMemory")}
            </DropdownMenuItem>
          </RowMenu>
        </div>
      ) : null}
    </li>
  );
}
