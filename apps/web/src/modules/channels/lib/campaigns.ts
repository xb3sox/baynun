/**
 * Pure helpers for WhatsApp template campaigns (issue #531): the messaging
 * limit picker, the new-campaign draft and the campaign states. No React,
 * no network.
 */

/** Meta's messaging limit tiers, then no limit. */
export const MESSAGING_LIMIT_OPTIONS = [
  "250",
  "2000",
  "10000",
  "100000",
  "unlimited",
] as const;
export type MessagingLimitOption = (typeof MESSAGING_LIMIT_OPTIONS)[number];
export type MessagingLimit = 250 | 2000 | 10_000 | 100_000;

const LIMIT_BY_OPTION = {
  "250": 250,
  "2000": 2000,
  "10000": 10_000,
  "100000": 100_000,
  unlimited: null,
} as const satisfies Record<MessagingLimitOption, MessagingLimit | null>;

export function messagingLimitFromOption(
  option: MessagingLimitOption,
): MessagingLimit | null {
  return LIMIT_BY_OPTION[option];
}

export function messagingLimitOption(
  limit: number | null,
): MessagingLimitOption {
  return (
    MESSAGING_LIMIT_OPTIONS.find(
      (option) => LIMIT_BY_OPTION[option] === limit,
    ) ?? "unlimited"
  );
}

export interface CampaignDraft {
  name: string;
  connectionId: string;
  templateId: string;
  segmentId: string;
  parameters: string[];
  sendNow: boolean;
  /** ISO instant; only used when `sendNow` is false. */
  scheduledAt: string;
}

export const EMPTY_CAMPAIGN_DRAFT: CampaignDraft = {
  name: "",
  connectionId: "",
  templateId: "",
  segmentId: "",
  parameters: [],
  sendNow: true,
  scheduledAt: "",
};

export interface CampaignErrors {
  name?: "required";
  connectionId?: "required";
  templateId?: "required";
  segmentId?: "required";
  parameters?: "required";
  scheduledAt?: "required" | "past";
}

/** The template's values in order, trimmed, as many as it has. */
function filledParameters(draft: CampaignDraft, variableCount: number) {
  return Array.from({ length: variableCount }, (_, i) =>
    (draft.parameters[i] ?? "").trim(),
  );
}

export function validateCampaignDraft(
  draft: CampaignDraft,
  variableCount: number,
  now: Date = new Date(),
): CampaignErrors {
  const errors: CampaignErrors = {};
  if (!draft.name.trim()) errors.name = "required";
  if (!draft.connectionId) errors.connectionId = "required";
  if (!draft.templateId) errors.templateId = "required";
  if (!draft.segmentId) errors.segmentId = "required";
  if (filledParameters(draft, variableCount).some((value) => !value)) {
    errors.parameters = "required";
  }
  if (!draft.sendNow) {
    const at = draft.scheduledAt ? new Date(draft.scheduledAt) : null;
    if (!at || Number.isNaN(at.getTime())) errors.scheduledAt = "required";
    else if (at.getTime() <= now.getTime()) errors.scheduledAt = "past";
  }
  return errors;
}

export interface CampaignBody {
  name: string;
  connectionId: string;
  templateId: string;
  segmentId: string;
  parameters: string[];
  scheduledAt?: string;
}

export function buildCampaignBody(
  draft: CampaignDraft,
  variableCount: number,
): CampaignBody {
  return {
    name: draft.name.trim(),
    connectionId: draft.connectionId,
    templateId: draft.templateId,
    segmentId: draft.segmentId,
    parameters: filledParameters(draft, variableCount),
    ...(draft.sendNow ? {} : { scheduledAt: draft.scheduledAt }),
  };
}

export const CAMPAIGN_STATUSES = [
  "scheduled",
  "running",
  "completed",
  "cancelled",
  "failed",
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export function canCancelCampaign(status: CampaignStatus): boolean {
  return status === "scheduled" || status === "running";
}

export type CampaignReasonKey =
  | "messagingLimit"
  | "templateUnavailable"
  | "connectionDisabled"
  | "segmentDeleted"
  | "other";

const REASON_KEYS: Record<string, CampaignReasonKey> = {
  messaging_limit: "messagingLimit",
  template_unavailable: "templateUnavailable",
  connection_disabled: "connectionDisabled",
  segment_deleted: "segmentDeleted",
};

/** Why a running campaign waits or a failed one stopped. */
export function campaignReasonKey(
  reason: string | null,
): CampaignReasonKey | null {
  if (!reason) return null;
  return REASON_KEYS[reason] ?? "other";
}

export type CampaignErrorKey =
  | "timePast"
  | "timeTooFar"
  | "templateNotApproved"
  | "templateParameters"
  | "connectionDisabled"
  | "notCancellable";

const ERROR_KEYS: Record<string, CampaignErrorKey> = {
  "whatsapp.campaign_time_past": "timePast",
  "whatsapp.campaign_time_too_far": "timeTooFar",
  "whatsapp.template_not_approved": "templateNotApproved",
  "whatsapp.template_parameters": "templateParameters",
  "whatsapp.connection_disabled": "connectionDisabled",
  "whatsapp.campaign_not_cancellable": "notCancellable",
};

/** A campaign-specific message for an API failure; null for the generic ones. */
export function campaignErrorKey(error: {
  status?: number;
  code?: string;
}): CampaignErrorKey | null {
  return (error.code && ERROR_KEYS[error.code]) || null;
}
