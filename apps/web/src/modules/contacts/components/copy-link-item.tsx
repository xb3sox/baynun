"use client";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { copyToClipboard } from "~/modules/agents/lib/deploy";

/**
 * "Copy link" in a record's menu: this page's address, and `search` when the
 * record opens over a list. Filters of the list stay out of it.
 */
export function CopyLinkItem({ search = "" }: { search?: string }) {
  const { t } = useTranslation("dashboard");
  const handleCopy = async () => {
    const { origin, pathname } = window.location;
    const isCopied = await copyToClipboard(`${origin}${pathname}${search}`);
    toast.add({
      title: t(isCopied ? "records.linkCopied" : "records.copyFailed"),
      type: isCopied ? "success" : "error",
    });
  };
  return (
    <DropdownMenuItem onClick={() => void handleCopy()}>
      <Icons.Link2 aria-hidden />
      {t("records.copyLink")}
    </DropdownMenuItem>
  );
}
