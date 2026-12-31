/**
 * Analytics CSV export (issue #105). Pure, so the layout and the
 * formula-injection guard are unit-tested without a database.
 */
import { csvCell } from "../inbox/export-format";

import type { StaffPerformance } from "./performance";
import type { listAnalyzedConversations, WorkspaceOverview } from "./service";

type AnalyzedConversation = Awaited<
  ReturnType<typeof listAnalyzedConversations>
>[number];

type ReportInput = Pick<
  WorkspaceOverview,
  | "period"
  | "totals"
  | "previousTotals"
  | "csat"
  | "sla"
  | "series"
  | "insights"
> & { agentName: string | null; conversations: AnalyzedConversation[] };

const TOTALS = [
  ["conversations", "conversations"],
  ["handed_off", "handedOff"],
  ["ai_replies", "aiReplies"],
  ["unanswered", "unanswered"],
  ["leads", "leads"],
  ["appointments", "appointments"],
] as const;

/** Inbox SLA targets met and missed in the period (issue #521). */
const SLA_TARGETS = [
  ["first_response", "firstResponse"],
  ["next_response", "nextResponse"],
  ["resolution", "resolution"],
] as const;

const row = (cells: (string | number | null)[]) =>
  cells
    .map((cell) => (typeof cell === "number" ? String(cell) : csvCell(cell)))
    .join(",");

/**
 * Custom field values as one JSON object keyed by the field's name, names
 * in code point order (stored JSON keeps no order).
 */
function customFieldsCell(fields: AnalyzedConversation["fields"]) {
  const entries = Object.values(fields ?? {})
    .map((field) => [field.name, field.value] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.length > 0 ? JSON.stringify(Object.fromEntries(entries)) : "";
}

/**
 * Tables separated by a blank line: the period summary (metric, value, the
 * equal period before while its chats are kept), one row per UTC day, the top
 * topics, and (issue #477) one row per analysed conversation with its
 * sentiment, intent, topic, follow-up need and custom fields. CRLF line
 * ends (RFC 4180).
 */
export function toAnalyticsCsv(report: ReportInput): string {
  const { period, totals, previousTotals, csat, sla, series, insights } =
    report;
  const lines = [
    row(["metric", "value", "previous_period"]),
    row(["from", period.from.toISOString(), null]),
    row(["until", period.until.toISOString(), null]),
    row(["time_zone", period.timeZone, null]),
    row(["agent", report.agentName ?? "all", null]),
    ...TOTALS.map(([label, key]) =>
      row([label, totals[key], previousTotals?.[key] ?? null]),
    ),
    row(["csat_up", csat.up, null]),
    row(["csat_down", csat.down, null]),
    row(["analyzed", insights.sentiment.analyzed, null]),
    row(["sentiment_positive", insights.sentiment.positive, null]),
    row(["sentiment_neutral", insights.sentiment.neutral, null]),
    row(["sentiment_negative", insights.sentiment.negative, null]),
    row(["needs_follow_up", insights.followUp.count, null]),
    ...SLA_TARGETS.flatMap(([label, key]) => [
      row([`sla_${label}_met`, sla[key].met, null]),
      row([`sla_${label}_missed`, sla[key].missed, null]),
    ]),
    "",
    row(["date", "conversations", "handed_off"]),
    ...series.map((day) => row([day.date, day.conversations, day.handedOff])),
    "",
    row(["topic", "conversations"]),
    ...insights.topics.map((topic) => row([topic.topic, topic.conversations])),
    "",
    row([
      "conversation_id",
      "created_at",
      "channel",
      "status",
      "priority",
      "sentiment",
      "intent",
      "topic",
      "needs_follow_up",
      "custom_fields",
    ]),
    ...report.conversations.map((item) =>
      row([
        item.id,
        item.createdAt.toISOString(),
        item.channel,
        item.status,
        item.priority,
        item.sentiment,
        item.intent,
        item.topic,
        item.needsFollowUp ? "yes" : "no",
        customFieldsCell(item.fields),
      ]),
    ),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

/** `analytics-7d-2030-06-15.csv`, plus a slug of the agent's id when filtered. */
export function analyticsCsvFilename(
  days: number,
  until: Date,
  agentId: string | null,
): string {
  const lastDay = new Date(until.getTime() - 1).toISOString().slice(0, 10);
  const agent = agentId ? `-${agentId.replaceAll(/[^\w-]/g, "")}` : "";
  return `analytics-${days}d-${lastDay}${agent}.csv`;
}

type PerformanceRow = StaffPerformance["staff"][number];

const PERFORMANCE_HEADER = [
  "type",
  "id",
  "name",
  "conversations",
  "first_responses",
  "first_response_avg_seconds",
  "first_response_median_seconds",
  "resolutions",
  "resolution_avg_seconds",
  "resolution_median_seconds",
  "csat_up",
  "csat_down",
];

const performanceRow = (type: "staff" | "team", item: PerformanceRow) =>
  row([
    type,
    item.id,
    item.name,
    item.conversations,
    item.firstResponse.count,
    item.firstResponse.averageSeconds,
    item.firstResponse.medianSeconds,
    item.resolution.count,
    item.resolution.averageSeconds,
    item.resolution.medianSeconds,
    item.csat.up,
    item.csat.down,
  ]);

/**
 * Issue #519: the range (days in the workspace's time zone), then one row
 * per staff member and one per team. Times are whole seconds, empty when
 * there is nothing to time. CRLF line ends (RFC 4180).
 */
export function toPerformanceCsv(
  report: Pick<StaffPerformance, "range" | "staff" | "teams">,
): string {
  const { range } = report;
  const lines = [
    row(["metric", "value"]),
    row(["from", range.from]),
    row(["to", range.to]),
    row(["time_zone", range.timeZone]),
    "",
    row(PERFORMANCE_HEADER),
    ...report.staff.map((item) => performanceRow("staff", item)),
    ...report.teams.map((item) => performanceRow("team", item)),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

/** `team-performance-2030-06-01-2030-06-30.csv`. */
export function performanceCsvFilename(range: { from: string; to: string }) {
  return `team-performance-${range.from}-${range.to}.csv`;
}
