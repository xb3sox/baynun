"use client";

import { useEffect, useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Textarea } from "@workspace/ui-web/textarea";

import { formatDateTime } from "~/modules/common/records/format";
import { ContactValueRow } from "~/modules/contacts/components/contact-value-row";
import { showMistake } from "~/modules/contacts/lib/show-mistake";

import type { LeadDraft, LeadField, LeadMistake } from "../lib/draft";
import type { LeadDetail } from "../lib/types";

/** Only what is known: an empty field shows while editing, not here. */
export function LeadFacts({
  lead,
  agent,
}: {
  lead: LeadDetail;
  agent: string | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const added = formatDateTime(lead.createdAt, i18n.language);
  const updated = formatDateTime(lead.updatedAt, i18n.language);
  return (
    <DetailList>
      {lead.phone ? (
        <ContactValueRow value={lead.phone} label={t("leads.fields.phone")} />
      ) : null}
      {lead.email ? (
        <ContactValueRow value={lead.email} label={t("leads.fields.email")} />
      ) : null}
      {!lead.phone && !lead.email ? (
        <DetailRow label={t("leads.fields.phone")}>
          <span className="text-muted-foreground">
            {t("records.notProvided")}
          </span>
        </DetailRow>
      ) : null}
      {lead.company ? (
        <DetailRow label={t("leads.fields.company")}>
          <bdi>{lead.company}</bdi>
        </DetailRow>
      ) : null}
      {lead.interest ? (
        <DetailRow label={t("leads.fields.interest")}>
          <p dir="auto" className="whitespace-pre-wrap">
            {lead.interest}
          </p>
        </DetailRow>
      ) : null}
      {agent ? (
        <DetailRow label={t("leads.fields.agent")}>
          <bdi>{agent}</bdi>
        </DetailRow>
      ) : null}
      {/* The header says when it was added: only a later change is news. */}
      {updated === added ? null : (
        <DetailRow label={t("leads.fields.updated")}>{updated}</DetailRow>
      )}
    </DetailList>
  );
}

/** As many letters as the API takes. */
const MAX_LENGTH = {
  name: 120,
  phone: 32,
  email: 254,
  company: 160,
  interest: 500,
} satisfies Record<LeadField, number>;

/** The same details as fields. The sheet's own Save sends them. */
export function LeadFields({
  draft,
  mistake,
  isSaving,
  onChange,
}: {
  draft: LeadDraft;
  mistake: { kind: LeadMistake } | undefined;
  isSaving: boolean;
  onChange: (patch: Partial<LeadDraft>) => void;
}) {
  const { t } = useTranslation("dashboard");
  const id = useId();
  const errorId = `${id}-error`;

  useEffect(() => {
    document.getElementById(`${id}-name`)?.focus();
  }, [id]);
  useEffect(() => {
    if (!mistake) return;
    showMistake(`${id}-${mistake.kind === "identity" ? "name" : "email"}`);
  }, [id, mistake]);

  /** What every field shares; the first three answer for the whole group. */
  const field = (name: LeadField, isInvalid = false) => ({
    id: `${id}-${name}`,
    value: draft[name],
    maxLength: MAX_LENGTH[name],
    readOnly: isSaving,
    autoComplete: "off",
    "aria-invalid": isInvalid,
    "aria-describedby": isInvalid ? errorId : undefined,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => onChange({ [name]: event.target.value }),
  });
  const label = (name: LeadField) => (
    <FieldLabel htmlFor={`${id}-${name}`}>
      {t(`leads.fields.${name}`)}
    </FieldLabel>
  );
  const isNobody = mistake?.kind === "identity";
  const message = mistake ? (
    <FieldError id={errorId}>
      {t(
        isNobody
          ? "records.errorIdentityRequired"
          : "contacts.errors.invalidEmail",
      )}
    </FieldError>
  ) : null;

  return (
    <div className="flex flex-col gap-4 pt-1">
      <Field data-invalid={isNobody}>
        {label("name")}
        <Input {...field("name", isNobody)} dir="auto" />
        {isNobody ? message : null}
      </Field>
      <Field data-invalid={isNobody}>
        {label("phone")}
        <Input {...field("phone", isNobody)} type="tel" dir="ltr" />
      </Field>
      <Field data-invalid={!!mistake}>
        {label("email")}
        <Input {...field("email", !!mistake)} type="email" dir="ltr" />
        {isNobody ? null : message}
      </Field>
      <Field>
        {label("company")}
        <Input {...field("company")} dir="auto" />
      </Field>
      <Field>
        {label("interest")}
        <Textarea
          {...field("interest")}
          dir="auto"
          rows={2}
          className="min-h-18 md:text-sm"
        />
      </Field>
    </div>
  );
}
