import { describe, expect, it } from "vitest";

import { analyticsCsvFilename, toAnalyticsCsv } from "./export";

const totals = {
  conversations: 3,
  handedOff: 1,
  leads: 2,
  appointments: 0,
  aiReplies: 5,
  unanswered: 1,
  aiModelReplies: 4,
  aiCostUsd: 0.02,
  aiCredits: 6,
};

const report: Parameters<typeof toAnalyticsCsv>[0] = {
  period: {
    days: 7,
    from: new Date("2030-06-09T00:00:00.000Z"),
    until: new Date("2030-06-16T00:00:00.000Z"),
    previousFrom: new Date("2030-06-02T00:00:00.000Z"),
    timeZone: "UTC",
  },
  totals,
  previousTotals: { ...totals, conversations: 1 },
  csat: { up: 4, down: 1 },
  sla: {
    firstResponse: { met: 6, missed: 2 },
    nextResponse: { met: 0, missed: 0 },
    resolution: { met: 3, missed: 1 },
  },
  series: [{ date: "2030-06-15", conversations: 3, handedOff: 1 }],
  insights: {
    sentiment: { analyzed: 3, positive: 1, neutral: 0, negative: 2 },
    topics: [
      { topic: "تأخير الشحن", conversations: 2 },
      { topic: "=refund", conversations: 1 },
    ],
    followUp: { count: 1, items: [] },
  },
  conversations: [
    {
      id: "conv_1",
      createdAt: new Date("2030-06-15T10:00:00.000Z"),
      channel: "whatsapp",
      status: "waiting",
      priority: "urgent",
      sentiment: "negative",
      intent: "طلب استرجاع",
      topic: "تأخير الشحن",
      needsFollowUp: true,
      fields: {
        order_number: { name: "رقم الطلب", value: "12345" },
        amount: { name: "Amount", value: 250 },
      },
    },
    {
      id: "conv_2",
      createdAt: new Date("2030-06-15T11:00:00.000Z"),
      channel: "widget",
      status: "closed",
      priority: "normal",
      sentiment: "positive",
      intent: "shipping question",
      topic: "delivery",
      needsFollowUp: false,
      fields: null,
    },
  ],
  agentName: '+Sales, "VIP"',
};

describe("analytics CSV (issues #105, #477)", () => {
  it("writes the summary then one row per day, CRLF ended", () => {
    const csv = toAnalyticsCsv(report);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(csv.split("\r\n")).toEqual([
      "metric,value,previous_period",
      "from,2030-06-09T00:00:00.000Z,",
      "until,2030-06-16T00:00:00.000Z,",
      "time_zone,UTC,",
      `agent,"'+Sales, ""VIP""",`,
      "conversations,3,1",
      "handed_off,1,1",
      "ai_replies,5,5",
      "unanswered,1,1",
      "leads,2,2",
      "appointments,0,0",
      "csat_up,4,",
      "csat_down,1,",
      "analyzed,3,",
      "sentiment_positive,1,",
      "sentiment_neutral,0,",
      "sentiment_negative,2,",
      "needs_follow_up,1,",
      "sla_first_response_met,6,",
      "sla_first_response_missed,2,",
      "sla_next_response_met,0,",
      "sla_next_response_missed,0,",
      "sla_resolution_met,3,",
      "sla_resolution_missed,1,",
      "",
      "date,conversations,handed_off",
      "2030-06-15,3,1",
      "",
      "topic,conversations",
      "تأخير الشحن,2",
      "'=refund,1",
      "",
      "conversation_id,created_at,channel,status,priority,sentiment,intent,topic,needs_follow_up,custom_fields",
      `conv_1,2030-06-15T10:00:00.000Z,whatsapp,waiting,urgent,negative,طلب استرجاع,تأخير الشحن,yes,"{""Amount"":250,""رقم الطلب"":""12345""}"`,
      "conv_2,2030-06-15T11:00:00.000Z,widget,closed,normal,positive,shipping question,delivery,no,",
      "",
    ]);
  });

  it("leaves the earlier period empty when its chats are not kept (#1177)", () => {
    const lines = toAnalyticsCsv({ ...report, previousTotals: null }).split(
      "\r\n",
    );
    expect(lines).toContain("conversations,3,");
    expect(lines).toContain("appointments,0,");
  });

  it("names the file by period, last day and agent", () => {
    const until = new Date("2030-06-16T00:00:00.000Z");
    expect(analyticsCsvFilename(30, until, null)).toBe(
      "analytics-30d-2030-06-15.csv",
    );
    expect(analyticsCsvFilename(7, until, 'ab"c/1')).toBe(
      "analytics-7d-2030-06-15-abc1.csv",
    );
  });
});
