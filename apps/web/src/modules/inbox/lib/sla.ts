/** Pure rules for inbox SLAs (issue #521): the time-left badge and the policy form. */
import { numberLocale } from "@workspace/i18n";

import type { ConversationSummary } from "./types";

export type ConversationSla = NonNullable<ConversationSummary["sla"]>;
export type SlaCurrent = NonNullable<ConversationSla["current"]>;
export type SlaTarget = SlaCurrent["target"];

export const SLA_TARGETS = [
  "firstResponse",
  "nextResponse",
  "resolution",
] as const;
export type SlaTargetField = (typeof SLA_TARGETS)[number];

/** Conversation priorities, most urgent first (the API's enum). */
export const SLA_PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type SlaPriority = (typeof SLA_PRIORITIES)[number];

/** Channels a policy can match: never the playground (internal tests). */
export const SLA_CHANNELS = [
  "widget",
  "hosted",
  "api",
  "whatsapp",
  "email",
] as const;
export type SlaChannel = (typeof SLA_CHANNELS)[number];

/** Up to 30 days per target, in business minutes (the API's limit). */
export const SLA_MAX_MINUTES = 30 * 24 * 60;

const MINUTE_MS = 60_000;

/**
 * Business time left (or overdue) as at most two units in the UI language
 * (Latin digits): "2 hr 5 min", "45 min", "3 days 4 hr". Rounded up to the
 * minute, so a running clock never reads zero before it is due.
 */
export function formatSlaDuration(ms: number, language: string): string {
  const locale = numberLocale(language);
  const total = Math.max(1, Math.ceil(Math.abs(ms) / MINUTE_MS));
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const minutes = total % 60;
  const parts: [number, "day" | "hour" | "minute"][] =
    days > 0
      ? [
          [days, "day"],
          [hours, "hour"],
        ]
      : [
          [hours, "hour"],
          [minutes, "minute"],
        ];
  const units = parts
    .filter(([value]) => value > 0)
    .map(([value, unit]) =>
      new Intl.NumberFormat(locale, {
        numberingSystem: "latn",
        style: "unit",
        unit,
        unitDisplay: "short",
      }).format(value),
    );
  return new Intl.ListFormat(locale, { type: "unit", style: "narrow" }).format(
    units,
  );
}

const BADGE_STYLE = {
  running: "outline",
  at_risk: "warning",
  breached: "destructive",
} as const satisfies Record<SlaCurrent["state"], string>;

/** Badge look per clock state: calm, amber at 80% of the target, red once late. */
export function slaBadgeStyle(
  state: SlaCurrent["state"],
): (typeof BADGE_STYLE)[SlaCurrent["state"]] {
  return BADGE_STYLE[state];
}

/** One target field of the form: empty means "not tracked". */
export function parseSlaMinutes(value: string): number | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const minutes = Number(trimmed);
  return minutes >= 1 && minutes <= SLA_MAX_MINUTES ? minutes : undefined;
}

export interface SlaDraft {
  name: string;
  enabled: boolean;
  businessHoursOnly: boolean;
  firstResponse: string;
  nextResponse: string;
  resolution: string;
  priorities: SlaPriority[];
  channels: SlaChannel[];
  labelIds: string[];
  position: string;
}

export interface SlaPolicyFields {
  name: string;
  enabled: boolean;
  businessHoursOnly: boolean;
  firstResponseMinutes: number | null;
  nextResponseMinutes: number | null;
  resolutionMinutes: number | null;
  priorities: SlaPriority[];
  channels: SlaChannel[];
  labelIds: string[];
  position: number;
}

export const EMPTY_SLA_DRAFT: SlaDraft = {
  name: "",
  enabled: true,
  businessHoursOnly: true,
  firstResponse: "",
  nextResponse: "",
  resolution: "",
  priorities: [],
  channels: [],
  labelIds: [],
  position: "0",
};

/** A stored policy, as the API returns it. */
export interface SlaPolicyRow extends Omit<SlaPolicyFields, "channels"> {
  channels: readonly string[];
}

export const isSlaChannel = (value: string): value is SlaChannel =>
  (SLA_CHANNELS as readonly string[]).includes(value);

const minutesText = (value: number | null) =>
  value === null ? "" : String(value);

export function slaDraftOf(policy: SlaPolicyRow): SlaDraft {
  return {
    name: policy.name,
    enabled: policy.enabled,
    businessHoursOnly: policy.businessHoursOnly,
    firstResponse: minutesText(policy.firstResponseMinutes),
    nextResponse: minutesText(policy.nextResponseMinutes),
    resolution: minutesText(policy.resolutionMinutes),
    priorities: [...policy.priorities],
    channels: policy.channels.filter(isSlaChannel),
    labelIds: [...policy.labelIds],
    position: String(policy.position),
  };
}

export type SlaDraftError = "name" | "minutes" | "noTarget" | "position";

/** The API body for a valid draft, or the first problem to show. */
export function slaPolicyFromDraft(
  draft: SlaDraft,
): { ok: true; policy: SlaPolicyFields } | { ok: false; error: SlaDraftError } {
  const name = draft.name.trim();
  if (!name || name.length > 80) return { ok: false, error: "name" };
  const firstResponseMinutes = parseSlaMinutes(draft.firstResponse);
  const nextResponseMinutes = parseSlaMinutes(draft.nextResponse);
  const resolutionMinutes = parseSlaMinutes(draft.resolution);
  if (
    firstResponseMinutes === undefined ||
    nextResponseMinutes === undefined ||
    resolutionMinutes === undefined
  ) {
    return { ok: false, error: "minutes" };
  }
  if (
    firstResponseMinutes === null &&
    nextResponseMinutes === null &&
    resolutionMinutes === null
  ) {
    return { ok: false, error: "noTarget" };
  }
  const position = draft.position.trim() ? Number(draft.position) : 0;
  if (!Number.isInteger(position) || position < 0 || position > 1000) {
    return { ok: false, error: "position" };
  }
  return {
    ok: true,
    policy: {
      name,
      enabled: draft.enabled,
      businessHoursOnly: draft.businessHoursOnly,
      firstResponseMinutes,
      nextResponseMinutes,
      resolutionMinutes,
      priorities: draft.priorities,
      channels: draft.channels,
      labelIds: draft.labelIds,
      position,
    },
  };
}

/** Adds the value when missing, removes it when present (checkbox lists). */
export function toggleIn<T>(list: readonly T[], value: T): T[] {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value];
}
