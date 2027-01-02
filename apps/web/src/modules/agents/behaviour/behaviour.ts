import * as z from "zod";

import { api } from "~/lib/api/client";

import { savedAnalysisSettingsSchema } from "../analysis/analysis";
import { toApiError } from "../lib/api-error";
import { savedProcedureSchema } from "./procedures";

/**
 * Starter prompts, business hours and prompt variables (issue #101): saved
 * on the agent, so they apply on save, without a release. Limits mirror
 * updateAgentSchema in packages/api agents/router.ts.
 */
export const INSTRUCTIONS_MAX_LENGTH = 10_000;
export const STARTER_PROMPTS_MAX = 6;
export const STARTER_PROMPT_MAX_LENGTH = 160;
/** Three per day keeps the week within the API's 21 slots. */
export const SLOTS_PER_DAY_MAX = 3;
export const OFFLINE_REPLY_MAX_LENGTH = 500;
export const VARIABLE_KEY_MAX_LENGTH = 64;
export const VARIABLE_VALUE_MAX_LENGTH = 500;
/** Filled by the server with the workspace name; a saved value is ignored. */
export const BUILTIN_PROMPT_VARIABLES = ["company_name"] as const;
/** Sunday (0) first, as `dayOfWeek` is stored. */
export const WEEK_DAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** Mirrors PROMPT_VARIABLE_REGEX in packages/api chat/prompt-builder.ts. */
const PROMPT_VARIABLE_PATTERN = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
const VARIABLE_KEY_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const TIME_PATTERN = /^(\d{2}):(\d{2})$/;

const slotSchema = z.object({
  dayOfWeek: z.number().int(),
  startTime: z.string(),
  endTime: z.string(),
});

const savedBusinessHoursSchema = z.object({
  enabled: z.boolean(),
  timezone: z.string(),
  schedule: z.array(slotSchema),
  outOfHoursMessage: z.string().optional(),
});

/** The slice of GET /agents/:id these editors read. */
export const agentBehaviourSchema = z.object({
  agent: z.object({
    suggestedPrompts: z.array(z.string()).nullish(),
    businessHours: savedBusinessHoursSchema.nullish(),
    promptVariables: z.record(z.string(), z.string()).nullish(),
    analysisSettings: savedAnalysisSettingsSchema.nullish(),
    followUpSuggestions: z.boolean().optional(),
    clarifyingQuestions: z.boolean().optional(),
  }),
  latestVersion: z
    .object({
      systemPrompt: z.string(),
      modelName: z.string().optional(),
      /** The draft's procedures (issue #476): live once published. */
      procedures: z.array(savedProcedureSchema).default([]),
    })
    .nullable(),
});

export type AgentBehaviour = z.infer<typeof agentBehaviourSchema>;
export type HoursSlot = z.infer<typeof slotSchema>;
export type SavedBusinessHours = z.infer<typeof savedBusinessHoursSchema>;

/**
 * Own query key: the shared ["agent", …] cache is filled by views whose
 * schemas drop these fields.
 */
export function agentBehaviourQuery(orgId: string, agentId: string) {
  return {
    queryKey: ["agent-behaviour", orgId, agentId],
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await api.organizations[":id"].agents[":agentId"].$get({
        param: { id: orgId, agentId },
      });
      if (!res.ok) throw await toApiError(res);
      return agentBehaviourSchema.parse(await res.json());
    },
  };
}

// Starter prompts

export type StarterPromptsResult =
  | { ok: true; patch: string[] | null }
  | { ok: false; error: "tooMany" | "tooLong" };

/** Trimmed, without blanks or repeats; `patch: null` when nothing changed. */
export function buildStarterPromptsPatch(
  saved: readonly string[],
  draft: readonly string[],
): StarterPromptsResult {
  const prompts = [
    ...new Set(draft.map((prompt) => prompt.trim()).filter(Boolean)),
  ];
  if (prompts.some((prompt) => prompt.length > STARTER_PROMPT_MAX_LENGTH)) {
    return { ok: false, error: "tooLong" };
  }
  if (prompts.length > STARTER_PROMPTS_MAX) {
    return { ok: false, error: "tooMany" };
  }
  return { ok: true, patch: sameList(prompts, saved) ? null : prompts };
}

// Business hours

export interface BusinessHoursDraft {
  enabled: boolean;
  timezone: string;
  schedule: HoursSlot[];
  /** Empty sends the API's default offline message. */
  offlineReply: string;
}

/** What PATCH /agents/:id accepts under `businessHours`. */
export interface BusinessHoursPatch {
  enabled: boolean;
  timezone: string;
  schedule: HoursSlot[];
  outOfHoursMessage?: string;
}

export type BusinessHoursResult =
  | { ok: true; patch: BusinessHoursPatch | null }
  | { ok: false; error: "noHours" | "range"; invalidSlots: number[] };

export const DEFAULT_SLOT = { startTime: "09:00", endTime: "17:00" } as const;
/** A second shift on the same day (split shifts are common in Saudi). */
export const EXTRA_SLOT = { startTime: "18:00", endTime: "22:00" } as const;

/** Sunday to Thursday, 9 to 5: the usual Saudi work week. */
export const DEFAULT_WORK_WEEK: HoursSlot[] = [0, 1, 2, 3, 4].map(
  (dayOfWeek) => ({ dayOfWeek, ...DEFAULT_SLOT }),
);

export function toBusinessHoursDraft(
  saved: SavedBusinessHours | null | undefined,
  fallbackTimeZone: string,
): BusinessHoursDraft {
  if (!saved) {
    return {
      enabled: false,
      timezone: fallbackTimeZone,
      schedule: DEFAULT_WORK_WEEK,
      offlineReply: "",
    };
  }
  return {
    enabled: saved.enabled,
    timezone: saved.timezone || fallbackTimeZone,
    schedule: saved.schedule,
    offlineReply: saved.outOfHoursMessage ?? "",
  };
}

/** Validates the draft; `patch: null` when nothing changed. */
export function buildBusinessHoursPatch(
  saved: BusinessHoursDraft,
  draft: BusinessHoursDraft,
): BusinessHoursResult {
  const invalidSlots = draft.schedule.flatMap((slot, index) =>
    isValidSlot(slot) ? [] : [index],
  );
  if (invalidSlots.length > 0) {
    return { ok: false, error: "range", invalidSlots };
  }
  if (draft.enabled && draft.schedule.length === 0) {
    return { ok: false, error: "noHours", invalidSlots: [] };
  }
  const patch = toBusinessHoursPatch(draft);
  const unchanged =
    JSON.stringify(patch) === JSON.stringify(toBusinessHoursPatch(saved));
  return { ok: true, patch: unchanged ? null : patch };
}

export interface HoursGroup {
  /** First and last day that share the hours, Sunday first. */
  from: number;
  to: number;
  slots: { startTime: string; endTime: string }[];
}

/** The week in as few lines as it takes: days in a row with the same hours. */
export function groupSchedule(schedule: readonly HoursSlot[]): HoursGroup[] {
  const groups: HoursGroup[] = [];
  for (const day of WEEK_DAYS) {
    const slots = slotsOf(schedule, day);
    if (slots.length === 0) continue;
    const last = groups.at(-1);
    const isSame = JSON.stringify(last?.slots) === JSON.stringify(slots);
    if (last && last.to === day - 1 && isSame) last.to = day;
    else groups.push({ from: day, to: day, slots });
  }
  return groups;
}

/** A date on that weekday: 1 January 2023 was a Sunday. */
const dateOf = (index: number) => new Date(Date.UTC(2023, 0, 1 + index));

/** "Sun – Thu", or one day's name. */
export function weekdayRange(from: number, to: number, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    weekday: "short",
    timeZone: "UTC",
  });
  return from === to
    ? format.format(dateOf(from))
    : `${format.format(dateOf(from))} – ${format.format(dateOf(to))}`;
}

/** The hours of `day` on every day that is open. */
export function copyDayToOpenDays(
  schedule: readonly HoursSlot[],
  day: number,
): HoursSlot[] {
  const hours = slotsOf(schedule, day);
  return WEEK_DAYS.flatMap((dayOfWeek) =>
    schedule.some((slot) => slot.dayOfWeek === dayOfWeek)
      ? hours.map((slot) => ({ dayOfWeek, ...slot }))
      : [],
  );
}

function slotsOf(schedule: readonly HoursSlot[], day: number) {
  return schedule
    .filter((slot) => slot.dayOfWeek === day)
    .map(({ startTime, endTime }) => ({ startTime, endTime }))
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
}

/** Localised week day name, from a fixed Sunday (2023-01-01). */
export function weekdayName(dayOfWeek: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2023, 0, 1 + dayOfWeek)));
}

export function toBusinessHoursPatch(
  draft: BusinessHoursDraft,
): BusinessHoursPatch {
  const schedule = draft.schedule
    .map(({ dayOfWeek, startTime, endTime }) => ({
      dayOfWeek,
      startTime,
      endTime,
    }))
    .sort(
      (a, b) =>
        a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime),
    );
  const outOfHoursMessage = draft.offlineReply.trim();
  return {
    enabled: draft.enabled,
    timezone: draft.timezone,
    schedule,
    ...(outOfHoursMessage ? { outOfHoursMessage } : {}),
  };
}

function isValidSlot(slot: HoursSlot): boolean {
  const start = toMinutes(slot.startTime);
  const end = toMinutes(slot.endTime);
  return start !== null && end !== null && start < end;
}

/** "HH:MM" to minutes; "24:00" is the end of the day, as in the API. */
function toMinutes(value: string): number | null {
  const match = TIME_PATTERN.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) return 24 * 60;
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

// Prompt variables

export interface VariableRow {
  key: string;
  value: string;
}

export type VariableRowError =
  | "keyInvalid"
  | "keyReserved"
  | "keyDuplicate"
  | "valueMissing";

export type PromptVariablesResult =
  | { ok: true; patch: Record<string, string> | null }
  | { ok: false; rowErrors: (VariableRowError | null)[] };

export function toVariableRows(
  saved: Record<string, string> | null | undefined,
): VariableRow[] {
  return Object.entries(saved ?? {}).map(([key, value]) => ({ key, value }));
}

/**
 * Validates the rows like the API (blank rows are skipped); `patch: null`
 * when nothing changed. The whole record is sent: it replaces the saved one.
 */
export function buildPromptVariablesPatch(
  saved: Record<string, string> | null | undefined,
  rows: readonly VariableRow[],
): PromptVariablesResult {
  const seen = new Set<string>();
  const entries: [string, string][] = [];
  const rowErrors = rows.map((row): VariableRowError | null => {
    const key = row.key.trim();
    const value = row.value.trim();
    if (!key && !value) return null;
    if (!VARIABLE_KEY_PATTERN.test(key)) return "keyInvalid";
    if (isBuiltinVariable(key)) return "keyReserved";
    if (seen.has(key)) return "keyDuplicate";
    seen.add(key);
    if (!value) return "valueMissing";
    entries.push([key, value]);
    return null;
  });
  if (rowErrors.some(Boolean)) return { ok: false, rowErrors };

  const patch = Object.fromEntries(entries);
  const unchanged =
    JSON.stringify(sortedEntries(patch)) ===
    JSON.stringify(sortedEntries(saved ?? {}));
  return { ok: true, patch: unchanged ? null : patch };
}

/** The `{name}` variables a prompt uses, in order of first use. */
export function promptVariablesIn(template: string): string[] {
  return [
    ...new Set(
      [...template.matchAll(PROMPT_VARIABLE_PATTERN)].flatMap((match) =>
        match[1] ? [match[1]] : [],
      ),
    ),
  ];
}

/** Variables the prompt uses that have no value (publishing refuses these). */
export function missingPromptVariables(
  template: string,
  rows: readonly VariableRow[],
): string[] {
  const defined = new Set(
    rows.filter((row) => row.value.trim()).map((row) => row.key.trim()),
  );
  return promptVariablesIn(template).filter(
    (key) => !isBuiltinVariable(key) && !defined.has(key),
  );
}

export function isBuiltinVariable(key: string): boolean {
  return BUILTIN_PROMPT_VARIABLES.some((builtin) => builtin === key);
}

function sortedEntries(record: Record<string, string>): [string, string][] {
  return Object.entries(record).sort(([a], [b]) => a.localeCompare(b));
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}
