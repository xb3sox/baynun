import { FLOW_NEXT, parseKeywords } from "./flows";

import type { FlowDraft, FlowEdge, FlowNode } from "./flows";

/** Starter flows the owner edits from (issue #494). */
export const FLOW_TEMPLATES = ["leadCapture", "faqMenu", "booking"] as const;

export type FlowTemplate = (typeof FLOW_TEMPLATES)[number];

export type LeadCaptureText =
  | "name"
  | "trigger"
  | "intro"
  | "askName"
  | "askEmail"
  | "emailRetry"
  | "askPhone"
  | "phoneRetry"
  | "done";
export type FaqMenuText =
  | "name"
  | "menu"
  | "hours"
  | "shipping"
  | "returns"
  | "other"
  | "hoursAnswer"
  | "shippingAnswer"
  | "returnsAnswer";
export type BookingText =
  | "name"
  | "keywords"
  | "askName"
  | "askPhone"
  | "phoneRetry"
  | "slots"
  | "morning"
  | "afternoon"
  | "evening"
  | "confirm";

/** Each template's texts by key, in the dashboard's language. */
export interface TemplateTexts {
  leadCapture: (key: LeadCaptureText) => string;
  faqMenu: (key: FaqMenuText) => string;
  booking: (key: BookingText) => string;
}

const COLUMN = 280;
const ROW = 150;

/** A ready-to-edit flow; its texts follow the dashboard's language. */
export function flowTemplate(
  kind: FlowTemplate,
  texts: TemplateTexts,
): FlowDraft {
  switch (kind) {
    case "leadCapture":
      return leadCapture(texts.leadCapture);
    case "faqMenu":
      return faqMenu(texts.faqMenu);
    case "booking":
      return booking(texts.booking);
  }
}

/** Asks for name, email and phone; the answers become a lead. */
function leadCapture(text: TemplateTexts["leadCapture"]): FlowDraft {
  const nodes: FlowNode[] = [
    { id: "start", type: "start", position: at(0, 0), data: {} },
    {
      id: "intro",
      type: "message",
      position: at(0, 1),
      data: { text: text("intro") },
    },
    {
      id: "ask_name",
      type: "question",
      position: at(0, 2),
      data: { text: text("askName"), variable: "name", validation: "text" },
    },
    {
      id: "ask_email",
      type: "question",
      position: at(0, 3),
      data: {
        text: text("askEmail"),
        variable: "email",
        validation: "email",
        retryText: text("emailRetry"),
      },
    },
    {
      id: "ask_phone",
      type: "question",
      position: at(0, 4),
      data: {
        text: text("askPhone"),
        variable: "phone",
        validation: "phone",
        retryText: text("phoneRetry"),
      },
    },
    {
      id: "done",
      type: "end",
      position: at(0, 5),
      data: { text: text("done") },
    },
  ];
  return {
    name: text("name"),
    enabled: true,
    trigger: { type: "button", label: text("trigger") },
    nodes,
    edges: chain([
      "start",
      "intro",
      "ask_name",
      "ask_email",
      "ask_phone",
      "done",
    ]),
  };
}

/** A menu of common questions; "something else" hands back to the AI. */
function faqMenu(text: TemplateTexts["faqMenu"]): FlowDraft {
  const nodes: FlowNode[] = [
    { id: "start", type: "start", position: at(0, 0), data: {} },
    {
      id: "menu",
      type: "buttons",
      position: at(0, 1),
      data: {
        text: text("menu"),
        buttons: [
          { id: "hours", label: text("hours") },
          { id: "shipping", label: text("shipping") },
          { id: "returns", label: text("returns") },
          { id: "other", label: text("other") },
        ],
      },
    },
    {
      id: "hours_answer",
      type: "end",
      position: at(-1.5, 2.5),
      data: { text: text("hoursAnswer") },
    },
    {
      id: "shipping_answer",
      type: "end",
      position: at(-0.5, 3),
      data: { text: text("shippingAnswer") },
    },
    {
      id: "returns_answer",
      type: "end",
      position: at(0.5, 3),
      data: { text: text("returnsAnswer") },
    },
    { id: "to_ai", type: "ai", position: at(1.5, 2.5), data: {} },
  ];
  return {
    name: text("name"),
    enabled: true,
    trigger: { type: "conversation_start" },
    nodes,
    edges: [
      edge("start", FLOW_NEXT, "menu"),
      edge("menu", "hours", "hours_answer"),
      edge("menu", "shipping", "shipping_answer"),
      edge("menu", "returns", "returns_answer"),
      edge("menu", "other", "to_ai"),
    ],
  };
}

/** Takes a booking request, then hands it to a teammate to confirm. */
function booking(text: TemplateTexts["booking"]): FlowDraft {
  const nodes: FlowNode[] = [
    { id: "start", type: "start", position: at(0, 0), data: {} },
    {
      id: "ask_name",
      type: "question",
      position: at(0, 1),
      data: { text: text("askName"), variable: "name", validation: "text" },
    },
    {
      id: "ask_phone",
      type: "question",
      position: at(0, 2),
      data: {
        text: text("askPhone"),
        variable: "phone",
        validation: "phone",
        retryText: text("phoneRetry"),
      },
    },
    {
      id: "slot",
      type: "buttons",
      position: at(0, 3),
      data: {
        text: text("slots"),
        buttons: [
          { id: "morning", label: text("morning") },
          { id: "afternoon", label: text("afternoon") },
          { id: "evening", label: text("evening") },
        ],
      },
    },
    {
      id: "confirm",
      type: "handoff",
      position: at(0, 4.5),
      data: { text: text("confirm") },
    },
  ];
  return {
    name: text("name"),
    enabled: true,
    trigger: { type: "keyword", keywords: parseKeywords(text("keywords")) },
    nodes,
    edges: [
      ...chain(["start", "ask_name", "ask_phone", "slot"]),
      edge("slot", "morning", "confirm"),
      edge("slot", "afternoon", "confirm"),
      edge("slot", "evening", "confirm"),
    ],
  };
}

function at(column: number, row: number) {
  return { x: column * COLUMN, y: row * ROW };
}

function edge(source: string, exit: string, target: string): FlowEdge {
  return { id: `${source}-${exit}`, source, sourceHandle: exit, target };
}

function chain(ids: string[]): FlowEdge[] {
  return ids
    .slice(1)
    .map((target, index) => edge(ids[index] ?? "", FLOW_NEXT, target));
}
