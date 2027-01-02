/**
 * Pure helpers for Missions (issue #647): the new-mission draft, its checks
 * (mirroring the API's `createMissionSchema`), the mission and contact
 * states, and the error codes the page translates. No React, no network.
 */

export const MISSION_APPROVALS = ["none", "ai_drafts", "all"] as const;
export type MissionApproval = (typeof MISSION_APPROVALS)[number];

/** Where a mission follows up (issue #648); templates are WhatsApp's. */
export const MISSION_CHANNELS = [
  "whatsapp",
  "telegram",
  "messenger",
  "instagram",
] as const;
export type MissionChannel = (typeof MISSION_CHANNELS)[number];

/** The API's limit on the first message (Instagram's text limit). */
export const MAX_OPENING_CHARS = 1_000;
export const MISSION_STATUSES = [
  "running",
  "completed",
  "cancelled",
  "failed",
] as const;
export type MissionStatus = (typeof MISSION_STATUSES)[number];

export const MISSION_CONTACT_STATUSES = [
  "active",
  "awaiting_approval",
  "goal_reached",
  "declined",
  "opted_out",
  "limit_reached",
  "stopped",
  "skipped",
] as const;
export type MissionContactStatus = (typeof MISSION_CONTACT_STATUSES)[number];

export const missionTone = {
  running: "info",
  completed: "success",
  cancelled: "neutral",
  failed: "danger",
} as const satisfies Record<MissionStatus, string>;

export const missionContactTone = {
  active: "info",
  awaiting_approval: "warning",
  goal_reached: "success",
  declined: "neutral",
  opted_out: "danger",
  limit_reached: "neutral",
  stopped: "neutral",
  skipped: "neutral",
} as const satisfies Record<MissionContactStatus, string>;

/**
 * The counts beside a mission: where its contacts stand, then messages sent.
 * How many there are, and how many reached the goal, is its progress line.
 */
export const MISSION_STATS = [
  "active",
  "awaitingApproval",
  "declined",
  "optedOut",
  "limitReached",
  "stopped",
  "skipped",
  "messagesSent",
] as const;

export const GOAL_MIN_CHARS = 3;

/** Number fields stay strings while typed; the body converts them. */
export interface MissionDraft {
  name: string;
  goal: string;
  channel: MissionChannel;
  connectionId: string;
  templateId: string;
  /** Telegram: the bot; Messenger and Instagram: the Page. */
  channelId: string;
  /** The first message where there are no templates. */
  message: string;
  segmentId: string;
  parameters: string[];
  maxAttempts: string;
  followUpAfterHours: string;
  quietStart: string;
  quietEnd: string;
  timezone: string;
  approval: MissionApproval;
}

/** The API's defaults: 3 messages, 48 h apart, quiet 21:00-09:00 in Riyadh. */
export const EMPTY_MISSION_DRAFT: MissionDraft = {
  name: "",
  goal: "",
  channel: "whatsapp",
  connectionId: "",
  templateId: "",
  channelId: "",
  message: "",
  segmentId: "",
  parameters: [],
  maxAttempts: "3",
  followUpAfterHours: "48",
  quietStart: "21",
  quietEnd: "9",
  timezone: "Asia/Riyadh",
  approval: "ai_drafts",
};

export interface MissionErrors {
  name?: "required";
  goal?: "required" | "tooShort";
  connectionId?: "required";
  templateId?: "required";
  channelId?: "required";
  message?: "required";
  segmentId?: "required";
  parameters?: "required";
  maxAttempts?: "range";
  followUpAfterHours?: "range";
  quietHours?: "range";
  timezone?: "invalid";
}

/** The questions of a new mission, in the order they are asked. */
export const MISSION_STEPS = [
  "goal",
  "who",
  "message",
  "followUps",
  "review",
] as const;
export type MissionStep = (typeof MISSION_STEPS)[number];

/** What each step asks for, in the order its fields are focused in. */
const STEP_FIELDS = {
  goal: ["goal", "name"],
  who: ["segmentId"],
  message: ["connectionId", "templateId", "parameters", "channelId", "message"],
  followUps: ["maxAttempts", "followUpAfterHours", "quietHours", "timezone"],
  review: [],
} as const satisfies Record<MissionStep, readonly (keyof MissionErrors)[]>;

/** The first field of a step that needs another answer. */
export function firstErrorField(
  errors: MissionErrors,
  step: MissionStep,
): keyof MissionErrors | undefined {
  return STEP_FIELDS[step].find((field) => errors[field]);
}

/** Only the errors of one step: Continue checks nothing the person has not seen. */
export function errorsOfStep(
  errors: MissionErrors,
  step: MissionStep,
): MissionErrors {
  return Object.fromEntries(
    STEP_FIELDS[step]
      .filter((field) => errors[field])
      .map((field) => [field, errors[field]]),
  );
}

/**
 * Where Continue leads. The first time that is the next step. After a change
 * in an earlier one it is the first answer that is no longer complete, else
 * the step they had come to: answers that still stand are not asked twice.
 */
export function stepAfter(
  step: MissionStep,
  furthest: MissionStep,
  errors: MissionErrors,
): MissionStep {
  const from = MISSION_STEPS.indexOf(step) + 1;
  const to = Math.max(from, MISSION_STEPS.indexOf(furthest));
  return (
    MISSION_STEPS.slice(from, to).find((next) =>
      firstErrorField(errors, next),
    ) ??
    MISSION_STEPS[to] ??
    "review"
  );
}

function filledParameters(draft: MissionDraft, variableCount: number) {
  return Array.from({ length: variableCount }, (_, i) =>
    (draft.parameters[i] ?? "").trim(),
  );
}

function intIn(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    const format = new Intl.DateTimeFormat("en-US", { timeZone });
    return format.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

export function validateMissionDraft(
  draft: MissionDraft,
  variableCount: number,
): MissionErrors {
  const errors: MissionErrors = {};
  if (!draft.name.trim()) errors.name = "required";
  const goal = draft.goal.trim();
  if (!goal) errors.goal = "required";
  else if (goal.length < GOAL_MIN_CHARS) errors.goal = "tooShort";
  if (draft.channel === "whatsapp") {
    if (!draft.connectionId) errors.connectionId = "required";
    if (!draft.templateId) errors.templateId = "required";
    if (filledParameters(draft, variableCount).some((value) => !value)) {
      errors.parameters = "required";
    }
  } else {
    if (!draft.channelId) errors.channelId = "required";
    if (!draft.message.trim()) errors.message = "required";
  }
  if (!draft.segmentId) errors.segmentId = "required";
  if (intIn(draft.maxAttempts, 1, 10) === null) errors.maxAttempts = "range";
  if (intIn(draft.followUpAfterHours, 1, 720) === null) {
    errors.followUpAfterHours = "range";
  }
  if (
    intIn(draft.quietStart, 0, 23) === null ||
    intIn(draft.quietEnd, 0, 23) === null
  ) {
    errors.quietHours = "range";
  }
  if (!isValidTimeZone(draft.timezone)) errors.timezone = "invalid";
  return errors;
}

export interface MissionBody {
  name: string;
  goal: string;
  channel: MissionChannel;
  connectionId?: string;
  templateId?: string;
  parameters?: string[];
  channelId?: string;
  message?: string;
  segmentId: string;
  maxAttempts: number;
  followUpAfterHours: number;
  approval: MissionApproval;
  quietHours: { start: number; end: number };
  timezone: string;
}

/** Call after `validateMissionDraft` found no errors. */
export function buildMissionBody(
  draft: MissionDraft,
  variableCount: number,
): MissionBody {
  const target =
    draft.channel === "whatsapp"
      ? {
          connectionId: draft.connectionId,
          templateId: draft.templateId,
          segmentId: draft.segmentId,
          parameters: filledParameters(draft, variableCount),
        }
      : {
          channelId: draft.channelId,
          message: draft.message.trim(),
          segmentId: draft.segmentId,
        };
  return {
    name: draft.name.trim(),
    goal: draft.goal.trim(),
    channel: draft.channel,
    ...target,
    maxAttempts: Number(draft.maxAttempts),
    followUpAfterHours: Number(draft.followUpAfterHours),
    approval: draft.approval,
    quietHours: {
      start: Number(draft.quietStart),
      end: Number(draft.quietEnd),
    },
    timezone: draft.timezone,
  };
}

export function canCancelMission(status: MissionStatus): boolean {
  return status === "running";
}

export type MissionReasonKey =
  | "templateUnavailable"
  | "connectionDisabled"
  | "channelDisabled"
  | "segmentDeleted"
  | "other";

const REASON_KEYS: Record<string, MissionReasonKey> = {
  template_unavailable: "templateUnavailable",
  connection_disabled: "connectionDisabled",
  segment_deleted: "segmentDeleted",
};

/** Why a mission stopped on its own (status `failed`). */
export function missionReasonKey(
  reason: string | null,
  channel: MissionChannel = "whatsapp",
): MissionReasonKey | null {
  if (!reason) return null;
  const key = REASON_KEYS[reason] ?? "other";
  // The API has one code for a number, a bot and a Page.
  return key === "connectionDisabled" && channel !== "whatsapp"
    ? "channelDisabled"
    : key;
}

export type MissionErrorKey =
  | "notCancellable"
  | "noPendingDraft"
  | "aiUnavailable"
  | "templateNotApproved"
  | "templateParameters"
  | "connectionDisabled"
  | "channelDisabled"
  | "createNotFound"
  | "notFound";

/** Where the request came from: a 404 means a different thing in each. */
export type MissionErrorContext = "create" | "action";

const ERROR_KEYS: Record<string, MissionErrorKey> = {
  "mission.not_cancellable": "notCancellable",
  "mission.no_pending_draft": "noPendingDraft",
  "mission.ai_unavailable": "aiUnavailable",
  "whatsapp.template_not_approved": "templateNotApproved",
  "whatsapp.template_parameters": "templateParameters",
  "whatsapp.connection_disabled": "connectionDisabled",
  "mission.channel_disabled": "channelDisabled",
};

/** The step that can put a refused start right; the others say it where they are. */
export function failedStep(key: MissionErrorKey | null): MissionStep {
  return key === "templateNotApproved" ||
    key === "templateParameters" ||
    key === "connectionDisabled" ||
    key === "channelDisabled"
    ? "message"
    : "review";
}

/** A mission-specific message for an API failure; null for the generic ones. */
export function missionErrorKey(
  error: { status?: number; code?: string },
  context: MissionErrorContext = "action",
): MissionErrorKey | null {
  const key = error.code ? ERROR_KEYS[error.code] : undefined;
  if (key) return key;
  if (error.status !== 404) return null;
  // Creating: the chosen number, template or segment is gone. Cancel,
  // approve and reject: the mission or the contact is.
  return context === "create" ? "createNotFound" : "notFound";
}
