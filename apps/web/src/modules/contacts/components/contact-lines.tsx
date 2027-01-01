"use client";

import { useTranslation } from "@workspace/i18n";

import { formatPhone } from "~/modules/common/records/format";

import type { ContactSummary } from "../lib/types";

export function ContactLines({
  phone,
  typedPhone,
  email,
}: Pick<ContactSummary, "phone" | "typedPhone" | "email">) {
  const { t } = useTranslation("dashboard");
  if (!phone && !typedPhone && !email) {
    return (
      <span className="text-muted-foreground text-sm">
        {t("records.notProvided")}
      </span>
    );
  }
  return (
    <div className="flex min-w-0 flex-col text-sm">
      {phone ? (
        <bdi dir="ltr" className="max-w-full self-start truncate">
          {formatPhone(phone)}
        </bdi>
      ) : typedPhone ? (
        <TypedPhone phone={typedPhone} />
      ) : null}
      {email ? (
        <bdi
          dir="ltr"
          className="text-muted-foreground max-w-full self-start truncate"
        >
          {email}
        </bdi>
      ) : null}
    </div>
  );
}

/** A number the customer typed: shown as typed, never as a verified one. */
export function TypedPhone({ phone }: { phone: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <span className="flex min-w-0 flex-col">
      <bdi dir="ltr" className="max-w-full self-start truncate text-sm">
        {phone}
      </bdi>
      <span className="text-muted-foreground text-xs">
        {t("inbox.contact.phoneFromVisitor")}
      </span>
    </span>
  );
}
