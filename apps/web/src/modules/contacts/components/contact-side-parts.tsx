"use client";

import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Card } from "@workspace/ui-web/card";
import { StatusDot } from "@workspace/ui-web/status-dot";

import {
  formatDateTime,
  formatPhone,
  isolate,
} from "~/modules/common/records/format";
import { LabelChip } from "~/modules/inbox/components/label-chip";

import { SectionHeading } from "./contact-section";

import type { ContactDetail } from "../lib/types";
import type { StatusDotTone } from "@workspace/ui-web/status-dot";

const hasLabels = ({ labels }: ContactDetail) => labels.length > 0;
/** Without a number there is no consent to show. */
const hasConsent = ({ whatsapp, whatsappStatus }: ContactDetail) =>
  whatsappStatus !== "none" || whatsapp.length > 0;

/** With neither, the card below the details is left out. */
export const hasSideParts = (detail: ContactDetail) =>
  hasLabels(detail) || hasConsent(detail);

/** What the conversations say about the contact: their labels and consent. */
export function ContactSideParts({
  detail,
  className,
}: {
  detail: ContactDetail;
  className?: string;
}) {
  return (
    <Card className={cn("min-w-0 divide-y shadow-none", className)}>
      {hasLabels(detail) ? <LabelsPart labels={detail.labels} /> : null}
      {hasConsent(detail) ? <WhatsAppPart detail={detail} /> : null}
    </Card>
  );
}

function Part({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1 p-4 max-md:pt-1.5"
    >
      <SectionHeading id={headingId}>{title}</SectionHeading>
      {children}
    </section>
  );
}

function LabelsPart({ labels }: { labels: ContactDetail["labels"] }) {
  const { t } = useTranslation("dashboard");
  return (
    <Part title={t("contacts.detail.labels")}>
      <ul className="flex flex-wrap gap-1.5">
        {labels.map((label) => (
          <li key={label.id} className="flex min-w-0">
            <LabelChip name={label.name} color={label.color} />
          </li>
        ))}
      </ul>
    </Part>
  );
}

const CONSENT_TONE = {
  opted_out: "danger",
  opted_in: "success",
  unknown: "neutral",
  none: "neutral",
} satisfies Record<ContactDetail["whatsappStatus"], StatusDotTone>;

function WhatsAppPart({ detail }: { detail: ContactDetail }) {
  const { t, i18n } = useTranslation("dashboard");
  const { whatsapp, whatsappStatus } = detail;
  return (
    <Part title={t("contacts.detail.whatsapp")}>
      {/* Without a number the sentence says it all. */}
      {whatsappStatus === "none" ? null : (
        <StatusDot tone={CONSENT_TONE[whatsappStatus]}>
          {t(`contacts.whatsappStatus.${whatsappStatus}`)}
        </StatusDot>
      )}
      <p className="text-muted-foreground text-sm text-pretty">
        {t(`contacts.whatsappHint.${whatsappStatus}`)}
      </p>
      {whatsapp.length > 0 ? (
        <ul className="flex flex-col gap-2 pt-2 text-[0.8125rem]">
          {whatsapp.map((row) => (
            <li key={row.connectionId} className="flex flex-col gap-0.5">
              <span className="flex flex-wrap items-center justify-between gap-x-3">
                {row.displayPhoneNumber
                  ? t("contacts.detail.whatsappNumber", {
                      number: isolate(formatPhone(row.displayPhoneNumber)),
                    })
                  : t("contacts.detail.whatsappAnyNumber")}
                {/* With one number its answer is the one above. */}
                {whatsapp.length > 1 ? (
                  <StatusDot
                    tone={CONSENT_TONE[row.status]}
                    className="text-[0.8125rem]"
                  >
                    {t(`contacts.whatsappStatus.${row.status}`)}
                  </StatusDot>
                ) : null}
              </span>
              <time
                dateTime={row.eventAt}
                className="text-muted-foreground tabular-nums"
              >
                {formatDateTime(row.eventAt, i18n.language)}
              </time>
            </li>
          ))}
        </ul>
      ) : null}
    </Part>
  );
}
