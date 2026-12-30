"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui-web/sheet";

import { OwnerAssistant } from "./owner-assistant";

/**
 * "Ask a question" in Home's header, for owners and admins (#512). The sheet
 * stays in the page while closed, so the conversation is there on return.
 */
export function AskSheet({
  organizationId,
  slug,
}: {
  organizationId: string;
  slug: string;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Sheet>
      <SheetTrigger render={<Button variant="outline" />}>
        <Icons.MessageCircleQuestion aria-hidden />
        {t("home.assistant.open")}
      </SheetTrigger>
      <SheetContent size="sm" portal={{ keepMounted: true }}>
        <SheetHeader className="border-b">
          <SheetTitle className="text-base font-semibold">
            {t("home.assistant.title")}
          </SheetTitle>
          <SheetDescription>{t("home.assistant.description")}</SheetDescription>
        </SheetHeader>
        <OwnerAssistant organizationId={organizationId} slug={slug} />
      </SheetContent>
    </Sheet>
  );
}
