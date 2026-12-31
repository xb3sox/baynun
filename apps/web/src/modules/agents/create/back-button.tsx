"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

export function BackButton({ onClick }: { readonly onClick: () => void }) {
  const { t } = useTranslation("dashboard");
  return (
    <Button variant="ghost" onClick={onClick}>
      <Icons.ArrowLeft aria-hidden className="size-4 rtl:-scale-x-100" />
      {t("agents.create.back")}
    </Button>
  );
}
