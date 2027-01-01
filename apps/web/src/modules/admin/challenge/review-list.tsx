"use client";

import { useState } from "react";

import { numberLocale, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { CARD_ON_PHONE } from "../users/table/phone";
import { ReviewForm } from "./review-form";

import type { GetChallengeRepliesResponse } from "@workspace/api/schema";

type Reply = GetChallengeRepliesResponse["replies"][number];

// Cut at its own end, whatever language it is in, on the page's side.
const CLIPPED = "block truncate ltr:text-left rtl:text-right";

/** The challenge replies; a row opens its review. */
export function ReviewList({ replies }: { readonly replies: Reply[] }) {
  const { t, i18n } = useTranslation(["admin", "marketing"]);
  // The reply itself, not its id: a save may take it out of the list.
  const [open, setOpen] = useState<Reply | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const time = new Intl.DateTimeFormat(numberLocale(i18n.language), {
    numberingSystem: "latn",
    calendar: "gregory",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Riyadh",
  });
  const show = (reply: Reply) => {
    setOpen(reply);
    setIsOpen(true);
  };
  const index = replies.findIndex((reply) => reply.id === open?.id);
  const next = index >= 0 ? replies[index + 1] : undefined;

  return (
    <>
      <RecordList
        className={cn("w-full", CARD_ON_PHONE)}
        columns="8rem minmax(0,1fr) minmax(0,1.4fr) 11rem"
        headers={[
          t("challenge.columns.time"),
          t("challenge.columns.question"),
          t("challenge.columns.reply"),
          t("challenge.columns.review"),
        ]}
        aria-label={t("challenge.tableCaption")}
      >
        {replies.map((reply) => (
          <RecordRow key={reply.id}>
            <RecordCell
              phone="below"
              className="tabular-nums max-md:row-start-2 md:order-first"
            >
              {time.format(new Date(reply.createdAt))}
            </RecordCell>
            <RecordLink
              // The row link puts its text inside this button.
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label
              render={<button type="button" />}
              className="max-md:col-start-1 max-md:row-start-1"
              onClick={() => show(reply)}
            >
              <span dir="auto" className={CLIPPED}>
                {reply.question ?? "-"}
              </span>
            </RecordLink>
            <RecordCell phone="below" className="max-md:col-span-2">
              <span dir="auto" className={CLIPPED}>
                {reply.isRefusal ? t("challenge.refusal") : reply.reply}
              </span>
            </RecordCell>
            <RecordCell phone="end">
              <StatusDot
                tone={reply.dialect ? "success" : "neutral"}
                className="text-foreground"
              >
                {reply.dialect
                  ? t(`marketing:challenge.dialects.${reply.dialect}`)
                  : t("challenge.untaggedShort")}
                {reply.hasConsent && ` · ${t("challenge.publishedTag")}`}
              </StatusDot>
            </RecordCell>
          </RecordRow>
        ))}
      </RecordList>

      <Sheet open={isOpen} onOpenChange={setIsOpen}>
        <SheetContent size="md">
          <SheetHeader>
            <SheetTitle className="text-lg font-semibold">
              {t("challenge.reviewTitle")}
            </SheetTitle>
          </SheetHeader>
          {open && (
            <ReviewForm
              key={open.id}
              reply={open}
              onNext={next ? () => show(next) : null}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
