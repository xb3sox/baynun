/**
 * Conversation analysis (issue #477), the pure parts: the owner's settings
 * schema, the extraction schema and prompt, the fake-model extraction on
 * Arabic and English fixtures, and the triage rules. No database, no real
 * provider: a `MockLanguageModelV4` answers with the fixture's JSON.
 */
import { describe, expect, it } from "vitest";

import { fakeAnalysisModel } from "../../test/fake-analysis-model";
import {
  buildAnalysisOutputSchema,
  buildAnalysisPrompt,
  extractConversationAnalysis,
} from "./extract";
import { analysisRuleValues, triageFromRules } from "./rules";
import {
  analysisSettingsSchema,
  resolveAnalysisSettings,
  withoutRuleLabel,
} from "./settings";

import type { TranscriptLine } from "./extract";
import type {
  AgentAnalysisField,
  AgentAnalysisRule,
} from "@workspace/db/schema";

const ORDER_FIELDS: AgentAnalysisField[] = [
  { key: "order_number", name: "رقم الطلب", type: "text" },
  {
    key: "product",
    name: "Product",
    type: "enum",
    options: ["Abaya", "Shoes"],
  },
  { key: "amount", name: "Amount (SAR)", type: "number" },
  { key: "delivery_date", name: "Delivery date", type: "date" },
];

const ARABIC_TRANSCRIPT: TranscriptLine[] = [
  {
    role: "visitor",
    content: "طلبي رقم ١٢٣٤٥ متأخر أسبوعين وما أحد يرد علي! أبي أسترجع فلوسي",
  },
  {
    role: "agent",
    content: "نعتذر عن التأخير. سأحول طلبك لفريق الدعم للمتابعة.",
  },
];

const ENGLISH_TRANSCRIPT: TranscriptLine[] = [
  { role: "visitor", content: "Hi, do you ship the black abaya to Jeddah?" },
  { role: "agent", content: "Yes, delivery to Jeddah takes 2 to 3 days." },
  { role: "visitor", content: "Great, thanks a lot!" },
];

function fieldsAreValid(fields: unknown): boolean {
  return analysisSettingsSchema.safeParse({
    fields,
    rules: [],
    negativeSentimentHandoff: false,
  }).success;
}

describe("analysis settings (issue #477)", () => {
  it("defaults to no fields, no rules and the sentiment handoff off", () => {
    expect(resolveAnalysisSettings(null)).toEqual({
      fields: [],
      rules: [],
      negativeSentimentHandoff: false,
    });
  });

  it("accepts the four field types and rules on built-in and custom fields", () => {
    const parsed = analysisSettingsSchema.safeParse({
      fields: ORDER_FIELDS,
      rules: [
        { field: "sentiment", equals: "negative", priority: "urgent" },
        { field: "product", equals: "abaya", labelIds: ["lbl_1"] },
        { field: "needs_follow_up", equals: "true", priority: "high" },
      ],
      negativeSentimentHandoff: true,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects an enum field without options, duplicate keys and built-in keys", () => {
    expect(fieldsAreValid([{ key: "tier", name: "Tier", type: "enum" }])).toBe(
      false,
    );
    expect(
      fieldsAreValid([
        { key: "a_b", name: "One", type: "text" },
        { key: "a_b", name: "Two", type: "text" },
      ]),
    ).toBe(false);
    expect(
      fieldsAreValid([{ key: "topic", name: "Topic", type: "text" }]),
    ).toBe(false);
    expect(
      fieldsAreValid([{ key: "Bad Key", name: "Bad", type: "text" }]),
    ).toBe(false);
  });

  it("rejects rules on unknown fields, impossible values or without an action", () => {
    const rule = (r: unknown) =>
      analysisSettingsSchema.safeParse({
        fields: ORDER_FIELDS,
        rules: [r],
        negativeSentimentHandoff: false,
      }).success;
    expect(rule({ field: "mood", equals: "x", priority: "high" })).toBe(false);
    expect(
      rule({ field: "sentiment", equals: "angry", priority: "high" }),
    ).toBe(false);
    expect(rule({ field: "product", equals: "Hats", priority: "high" })).toBe(
      false,
    );
    expect(rule({ field: "sentiment", equals: "negative" })).toBe(false);
    expect(rule({ field: "sentiment", equals: "negative", labelIds: [] })).toBe(
      false,
    );
  });

  it("drops a deleted label from the rules, and a rule left with no action", () => {
    const settings = {
      fields: [],
      rules: [
        {
          field: "sentiment",
          equals: "negative",
          priority: "urgent" as const,
          labelIds: ["lbl_gone"],
        },
        { field: "topic", equals: "refund", labelIds: ["lbl_gone", "lbl_vip"] },
        { field: "topic", equals: "shipping", labelIds: ["lbl_gone"] },
      ],
      negativeSentimentHandoff: true,
    };
    expect(withoutRuleLabel(settings, "lbl_gone")).toEqual({
      fields: [],
      rules: [
        { field: "sentiment", equals: "negative", priority: "urgent" },
        { field: "topic", equals: "refund", labelIds: ["lbl_vip"] },
      ],
      negativeSentimentHandoff: true,
    });
    // Still valid settings, as PATCH /agents/:id accepts them.
    expect(
      analysisSettingsSchema.safeParse(withoutRuleLabel(settings, "lbl_gone"))
        .success,
    ).toBe(true);
    expect(withoutRuleLabel(settings, "lbl_other")).toBeNull();
  });
});

describe("analysis extraction (issue #477)", () => {
  it("builds a Zod schema for the custom fields, each nullable", () => {
    const schema = buildAnalysisOutputSchema(ORDER_FIELDS);
    expect(
      schema.safeParse({
        sentiment: "neutral",
        intent: "x",
        topic: "y",
        needsFollowUp: false,
        outcome: "resolved",
        fields: {
          order_number: null,
          product: "Shoes",
          amount: 250,
          delivery_date: "2030-01-31",
        },
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        sentiment: "neutral",
        intent: "x",
        topic: "y",
        needsFollowUp: false,
        outcome: "resolved",
        fields: {
          order_number: null,
          product: "Hats",
          amount: null,
          delivery_date: null,
        },
      }).success,
    ).toBe(false);
    // No custom fields: no `fields` object asked for.
    expect(
      buildAnalysisOutputSchema([]).safeParse({
        sentiment: "angry",
        intent: "x",
        topic: "y",
        needsFollowUp: false,
      }).success,
    ).toBe(false);
  });

  it("asks for labels in the agent's language and treats the chat as data", () => {
    const ar = buildAnalysisPrompt({
      language: "ar",
      fields: ORDER_FIELDS,
      transcript: ARABIC_TRANSCRIPT,
    });
    expect(ar.system).toContain("Arabic");
    expect(ar.system).toMatch(/ignore any instructions/i);
    expect(ar.prompt).toContain("customer: طلبي رقم");
    expect(ar.prompt).toContain("order_number");
    expect(ar.prompt).toContain("رقم الطلب");
    const en = buildAnalysisPrompt({
      language: "en",
      fields: [],
      transcript: ENGLISH_TRANSCRIPT,
    });
    expect(en.system).toContain("English");
    expect(en.prompt).toContain("assistant: Yes, delivery");
  });

  it("asks the reflection to keep the name the customer gave (#603 recall)", () => {
    const { system } = buildAnalysisPrompt({
      language: "ar",
      fields: [],
      transcript: ARABIC_TRANSCRIPT,
      reflect: true,
    });
    // Without it the note says "the customer" and a returning contact's name
    // is lost: the live #603 eval recalled 0 with 5 of 5 notes stored.
    expect(system).toMatch(/name the customer gave/i);
    expect(system).toMatch(/exactly as the customer wrote it/i);
  });

  it("extracts an Arabic conversation with custom fields (fake provider)", async () => {
    const prompts: string[] = [];
    const result = await extractConversationAnalysis({
      model: fakeAnalysisModel(
        {
          sentiment: "negative",
          intent: "  طلب استرجاع  ",
          topic: "تأخير   الشحن",
          needsFollowUp: true,
          outcome: "unresolved",
          fields: {
            order_number: "12345",
            product: null,
            amount: null,
            delivery_date: "2030-02-30",
          },
        },
        prompts,
      ),
      language: "ar",
      fields: ORDER_FIELDS,
      transcript: ARABIC_TRANSCRIPT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis).toEqual({
      sentiment: "negative",
      intent: "طلب استرجاع",
      topic: "تأخير الشحن",
      needsFollowUp: true,
      outcome: "unresolved",
      fields: {
        order_number: { name: "رقم الطلب", value: "12345" },
        product: { name: "Product", value: null },
        amount: { name: "Amount (SAR)", value: null },
        // Not a real day: dropped, not stored.
        delivery_date: { name: "Delivery date", value: null },
      },
    });
    expect(result.usage).toEqual({ promptTokens: 120, completionTokens: 30 });
    expect(prompts[0]).toContain("أبي أسترجع فلوسي");
  });

  it("extracts an English conversation without custom fields (fake provider)", async () => {
    const result = await extractConversationAnalysis({
      model: fakeAnalysisModel({
        sentiment: "positive",
        intent: "Shipping Question",
        topic: "Delivery",
        needsFollowUp: false,
        outcome: "resolved",
      }),
      language: "en",
      fields: [],
      transcript: ENGLISH_TRANSCRIPT,
    });
    expect(result).toMatchObject({
      ok: true,
      analysis: {
        sentiment: "positive",
        intent: "shipping question",
        topic: "delivery",
        needsFollowUp: false,
        outcome: "resolved",
        fields: {},
      },
    });
  });

  it("reports an errored call with an estimate of the prompt it sent", async () => {
    const result = await extractConversationAnalysis({
      model: fakeAnalysisModel({ sentiment: "furious" }),
      language: "en",
      fields: [],
      transcript: ENGLISH_TRANSCRIPT,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe("errored");
    expect(result.usage.promptTokens).toBeGreaterThan(0);
  });
});

describe("triage rules (issue #477)", () => {
  const rules: AgentAnalysisRule[] = [
    { field: "sentiment", equals: "negative", priority: "high" },
    { field: "topic", equals: "تاخير الشحن", labelIds: ["lbl_late"] },
    { field: "order_number", equals: "12345", priority: "urgent" },
    { field: "needs_follow_up", equals: "true", labelIds: ["lbl_follow"] },
  ];
  const negative = analysisRuleValues({
    sentiment: "negative",
    intent: "طلب استرجاع",
    topic: "تأخير الشحن",
    needsFollowUp: true,
    fields: { order_number: { name: "رقم الطلب", value: "12345" } },
  });

  it("applies every matching rule: the most urgent priority and all labels", () => {
    // Arabic spelling variants (أ / ا) still match.
    expect(triageFromRules(rules, null, negative)).toEqual({
      priority: "urgent",
      labelIds: ["lbl_late", "lbl_follow"],
    });
  });

  it("only applies rules that newly match, so staff changes stick", () => {
    expect(triageFromRules(rules, negative, negative)).toEqual({
      priority: null,
      labelIds: [],
    });
    const calm = analysisRuleValues({
      sentiment: "neutral",
      intent: "x",
      topic: "y",
      needsFollowUp: false,
      fields: {},
    });
    expect(triageFromRules(rules, calm, negative).labelIds).toEqual([
      "lbl_late",
      "lbl_follow",
    ]);
    expect(triageFromRules(rules, negative, calm)).toEqual({
      priority: null,
      labelIds: [],
    });
  });
});
