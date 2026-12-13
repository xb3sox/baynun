/**
 * Pure config diff between two agent configurations, ported from the legacy
 * app (`src/lib/agent-diff.ts`, issue #78). Meant for "what changes if I
 * restore version N" views and as a no-op guard (empty diff: nothing to
 * restore). Client-safe: no db, no env.
 */

/** `agent_version` fields a restore changes, in display order. */
export const AGENT_VERSION_CONFIG_FIELDS = [
  "systemPrompt",
  "modelProvider",
  "modelName",
  "temperature",
  "maxTokens",
  "refusalPhrase",
  "replyStyle",
  "procedures",
  "flows",
] as const;

export interface AgentConfigFieldDiff {
  field: string;
  /** Current (live) value. */
  from: unknown;
  /** Restore-target value. */
  to: unknown;
}

/**
 * Deterministic JSON with recursively sorted keys, so key order in a stored
 * snapshot never registers as a change. Arrays keep their order.
 */
const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
};

const isUnset = (value: unknown) =>
  value === null || value === undefined || value === "";

/** null / undefined / "" are all "unset" and compare equal to each other. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (isUnset(a) || isUnset(b)) return isUnset(a) && isUnset(b);
  if (typeof a === "object" || typeof b === "object") {
    return stableStringify(a) === stableStringify(b);
  }
  return a === b;
};

/**
 * Fields that differ between two configs, in `fields` order. Identity,
 * version number, author and timestamps are never compared unless listed.
 */
export const diffAgentConfigs = (
  current: Partial<Record<string, unknown>>,
  target: Partial<Record<string, unknown>>,
  fields: readonly string[] = AGENT_VERSION_CONFIG_FIELDS,
): AgentConfigFieldDiff[] =>
  fields.flatMap((field) => {
    const from = current[field];
    const to = target[field];
    return sameValue(from, to) ? [] : [{ field, from, to }];
  });
