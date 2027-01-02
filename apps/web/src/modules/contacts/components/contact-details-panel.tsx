"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";

import { formatDate } from "~/modules/common/records/format";
import { LtrValue } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { DetailsSkeleton } from "~/modules/common/states/skeletons";

import { contacts } from "../lib/api";
import { ContactFieldsForm } from "./contact-fields-form";
import { SectionHeading } from "./contact-section";
import { ContactValueRow } from "./contact-value-row";

import type { ContactDetail, ContactFieldDef } from "../lib/types";

/** Who this is: read as a short list, edited in the same place. */
export function ContactDetailsPanel({
  organizationId,
  detail,
  isEditing,
  onEditingChange,
  className,
}: {
  organizationId: string;
  detail: ContactDetail;
  isEditing: boolean;
  onEditingChange: (isEditing: boolean) => void;
  className?: string;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const fields = useQuery(contacts.queries.fields(organizationId));
  const headingId = useId();
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  // Saved, cancelled or discarded: back to the button it started from.
  useEffect(() => {
    if (wasEditing.current && !isEditing) editRef.current?.focus();
    wasEditing.current = isEditing;
  }, [isEditing]);

  const definitions = fields.isError ? (
    <LoadErrorRow
      title={t("contacts.fields.listError")}
      // The card is narrow, and the button says what to do.
      fix=""
      retryLabel={t("records.retry")}
      onRetry={() => fields.refetch()}
    />
  ) : null;

  return (
    <section aria-labelledby={headingId} className="contents">
      <Card className={cn("min-w-0 p-4 shadow-none max-md:pt-1.5", className)}>
        {isEditing ? (
          <ContactFieldsForm
            organizationId={organizationId}
            detail={detail}
            fields={fields.data}
            fieldsError={definitions}
            headingId={headingId}
            onDone={() => onEditingChange(false)}
          />
        ) : (
          <>
            <SectionHeading
              id={headingId}
              action={
                <Button
                  ref={editRef}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground -me-3"
                  aria-describedby={headingId}
                  onClick={() => onEditingChange(true)}
                >
                  {t("common:edit")}
                </Button>
              }
            >
              {t("contacts.detail.details")}
            </SectionHeading>
            <ContactFacts
              detail={detail}
              fields={fields.data}
              fieldsError={definitions}
            />
          </>
        )}
      </Card>
    </section>
  );
}

/** Narrower names than elsewhere: a whole phone number fits beside its copy. */
const FACTS =
  "[&>[data-slot=detail-row]]:@3xs:grid-cols-[5.5rem_minmax(0,1fr)]";

/** Only what is known: an empty field shows while editing, not here. */
function ContactFacts({
  detail,
  fields,
  fieldsError,
}: {
  detail: ContactDetail;
  fields: readonly ContactFieldDef[] | undefined;
  fieldsError: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const { phone, typedPhone, email, emailTrusted, customFields } = detail;
  const stored = Object.values(customFields).filter((value) => value.trim());
  const filled = (fields ?? []).filter(({ key }) => customFields[key]?.trim());

  if (!phone && !typedPhone && !email && stored.length === 0) {
    return (
      <p className="text-muted-foreground text-sm text-pretty">
        {t("inbox.contact.noDetails")}
      </p>
    );
  }

  const number = phone ?? typedPhone;
  return (
    <div className="flex flex-col">
      <DetailList className={FACTS}>
        {number ? (
          <ContactValueRow value={number} label={t("contacts.detail.phone")}>
            {phone ? null : (
              <Caution>{t("inbox.contact.phoneFromVisitor")}</Caution>
            )}
          </ContactValueRow>
        ) : null}
        {email ? (
          <ContactValueRow value={email} label={t("contacts.detail.email")}>
            {emailTrusted ? null : (
              <Caution>{t("inbox.contact.phoneFromVisitor")}</Caution>
            )}
          </ContactValueRow>
        ) : null}
      </DetailList>
      {stored.length === 0 ? null : fieldsError ? (
        <div className="pt-2">{fieldsError}</div>
      ) : fields ? (
        <DetailList className={FACTS}>
          {filled.map((field) => (
            <DetailRow
              key={field.id}
              label={<bdi dir="auto">{field.label}</bdi>}
            >
              <FieldValue field={field} value={customFields[field.key] ?? ""} />
            </DetailRow>
          ))}
        </DetailList>
      ) : (
        <DetailsSkeleton rows={stored.length} />
      )}
    </div>
  );
}

/** Says under a value how far to trust it. */
function Caution({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-muted-foreground text-[0.8125rem] text-pretty">
      {children}
    </p>
  );
}

function FieldValue({
  field,
  value,
}: {
  field: ContactFieldDef;
  value: string;
}) {
  const { i18n } = useTranslation();
  if (field.type === "number") return <LtrValue>{value}</LtrValue>;
  // A day has no time zone: midnight here, so it never slips to the day before.
  if (field.type === "date") {
    return formatDate(`${value}T00:00`, i18n.language);
  }
  return <bdi dir="auto">{value}</bdi>;
}
