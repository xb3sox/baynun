"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { useMembers } from "~/modules/common/records/use-workspace-lookups";
import {
  CONTROL_ROW,
  QUIET_MENU,
  QUIET_TRIGGER,
} from "~/modules/inbox/components/details-parts";

import { LEAD_STATUSES } from "../lib/state";
import { LeadStatusDot } from "./lead-status";

import type { LeadStatus } from "../lib/state";
import type { LeadDetail } from "../lib/types";
import type { useLeadUpdate } from "../lib/use-lead-update";

const UNASSIGNED = "none";
/** As wide as its value, so the arrow stands beside it. */
const TRIGGER = cn(
  QUIET_TRIGGER,
  "w-fit max-w-[calc(100%+1rem)] justify-start",
);
/** As high as the rows of every other menu on a phone. */
const PHONE_ROW = "max-md:min-h-11";

/** Where the lead stands and who follows up. Each choice saves at once. */
export function LeadControls({
  organizationId,
  lead,
  update,
}: {
  organizationId: string;
  lead: LeadDetail;
  update: ReturnType<typeof useLeadUpdate>;
}) {
  const { t } = useTranslation("dashboard");
  const { members, ready: areMembersReady } = useMembers(organizationId);
  const [announcement, setAnnouncement] = useState("");
  // The choice shows while it is being saved; refused, the old one is back.
  const pending = update.isPending ? update.variables.patch : undefined;
  const status = pending?.status ?? lead.status;
  const assignee =
    (pending?.assignedUserId === undefined
      ? lead.assignedUserId
      : pending.assignedUserId) ?? UNASSIGNED;

  const people = [
    { value: UNASSIGNED, label: t("records.unassigned") },
    ...members.map(({ id, label }) => ({ value: id, label })),
  ];
  // Someone outside the list still has a name here: a former member once the
  // whole list is known.
  if (!people.some(({ value }) => value === assignee)) {
    people.push({
      value: assignee,
      label: areMembersReady
        ? t("records.formerMember")
        : t("records.assignedMember"),
    });
  }

  const save = (
    patch: { status: LeadStatus } | { assignedUserId: string | null },
    done: string,
  ) =>
    update.mutate(
      { organizationId, leadId: lead.id, patch },
      // Said only once the server took it.
      { onSuccess: () => setAnnouncement(done) },
    );

  return (
    <>
      <DetailList>
        <DetailRow label={t("leads.fields.status")} className={CONTROL_ROW}>
          <Select
            value={status}
            // Not "disabled" while it saves: that would drop the focus.
            readOnly={update.isPending}
            onValueChange={(next) => {
              if (!next || next === lead.status) return;
              save(
                { status: next },
                t("leads.updated.status", {
                  status: t(`leads.status.${next}`),
                }),
              );
            }}
          >
            <SelectTrigger
              id={`lead-${lead.id}-status`}
              size="sm"
              className={TRIGGER}
              aria-label={t("leads.fields.status")}
            >
              <SelectValue>
                <LeadStatusDot status={status} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start" className={QUIET_MENU}>
              {LEAD_STATUSES.map((value) => (
                <SelectItem key={value} value={value} className={PHONE_ROW}>
                  <LeadStatusDot status={value} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </DetailRow>
        <DetailRow label={t("leads.fields.assignee")} className={CONTROL_ROW}>
          <Select
            items={people}
            value={assignee}
            readOnly={update.isPending}
            onValueChange={(next) => {
              if (!next || next === (lead.assignedUserId ?? UNASSIGNED)) return;
              save(
                { assignedUserId: next === UNASSIGNED ? null : next },
                t("leads.updated.assignee"),
              );
            }}
          >
            <SelectTrigger
              id={`lead-${lead.id}-assignee`}
              size="sm"
              className={TRIGGER}
              aria-label={t("leads.fields.assignee")}
            >
              <SelectValue>
                <span dir="auto">
                  {people.find(({ value }) => value === assignee)?.label}
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start" className={QUIET_MENU}>
              {people.map(({ value, label }) => (
                <SelectItem key={value} value={value} className={PHONE_ROW}>
                  <span dir="auto" className="min-w-0 truncate">
                    {label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </DetailRow>
      </DetailList>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </>
  );
}
