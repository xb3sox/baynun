import { describe, expect, it, vi } from "vitest";

import {
  findTriggeredFlow,
  FLOW_MAX_RETRIES,
  flowStarterLabels,
  interpolateFlowText,
  normalizeFlowText,
  parseFlowAnswer,
  runFlowTurn,
} from "./flows";

import type { FlowActionCall, FlowActionResult } from "./flows";
import type {
  AgentFlow,
  AgentFlowEdge,
  AgentFlowNode,
  ConversationFlowState,
} from "@workspace/db/schema";

const at = { x: 0, y: 0 };
const NOW = new Date("2026-12-09T10:00:00.000Z");

function edge(source: string, target: string, sourceHandle = "next") {
  return {
    id: `${source}-${sourceHandle}-${target}`,
    source,
    sourceHandle,
    target,
  } satisfies AgentFlowEdge;
}

/** Lead capture: menu, name, email (validated), a branch, then an action. */
const leadFlow: AgentFlow = {
  id: "flow_lead",
  name: "Lead capture",
  enabled: true,
  trigger: { type: "conversation_start" },
  nodes: [
    { id: "start", type: "start", position: at, data: {} },
    {
      id: "welcome",
      type: "message",
      position: at,
      data: { text: "Welcome!" },
    },
    {
      id: "menu",
      type: "buttons",
      position: at,
      data: {
        text: "What do you need?",
        buttons: [
          { id: "quote", label: "Get a quote" },
          { id: "human", label: "Talk to a person" },
          { id: "other", label: "Something else" },
        ],
      },
    },
    {
      id: "ask_name",
      type: "question",
      position: at,
      data: { text: "Your name?", variable: "name", validation: "text" },
    },
    {
      id: "ask_email",
      type: "question",
      position: at,
      data: {
        text: "Thanks {{name}}, your email?",
        variable: "email",
        validation: "email",
        retryText: "That email looks wrong, try again",
      },
    },
    {
      id: "is_vip",
      type: "condition",
      position: at,
      data: { variable: "email", operator: "contains", value: "@vip." },
    },
    {
      id: "save",
      type: "http",
      position: at,
      data: { toolId: "tool_crm", saveAs: "crm" },
    },
    {
      id: "saved",
      type: "end",
      position: at,
      data: { text: "Saved as {{crm_id}}, {{name}}." },
    },
    {
      id: "save_failed",
      type: "handoff",
      position: at,
      data: { text: "A teammate will follow up." },
    },
    { id: "vip", type: "message", position: at, data: { text: "VIP!" } },
    { id: "to_ai", type: "ai", position: at, data: {} },
    { id: "handoff", type: "handoff", position: at, data: {} },
  ],
  edges: [
    edge("start", "welcome"),
    edge("welcome", "menu"),
    edge("menu", "ask_name", "quote"),
    edge("menu", "handoff", "human"),
    edge("menu", "to_ai", "other"),
    edge("ask_name", "ask_email"),
    edge("ask_email", "is_vip"),
    edge("is_vip", "vip", "true"),
    edge("is_vip", "save", "false"),
    edge("save", "saved", "success"),
    edge("save", "save_failed", "failure"),
    // "vip" has no edge: the flow ends there.
  ],
};

function flow(
  overrides: Partial<AgentFlow> & Pick<AgentFlow, "nodes" | "edges">,
): AgentFlow {
  return {
    id: "flow_x",
    name: "X",
    enabled: true,
    trigger: { type: "keyword", keywords: ["menu"] },
    ...overrides,
  };
}

function waitingAt(
  nodeId: string,
  variables: Record<string, string> = {},
  retries = 0,
): ConversationFlowState {
  return {
    flowId: leadFlow.id,
    name: leadFlow.name,
    nodeId,
    status: "waiting",
    variables,
    retries,
    updatedAt: "2026-12-09T09:00:00.000Z",
  };
}

const okAction = vi.fn<(call: FlowActionCall) => Promise<FlowActionResult>>(
  async (_call: FlowActionCall): Promise<FlowActionResult> => ({
    ok: true,
    body: { id: "L-42", nested: { no: 1 }, "bad key": "x" },
  }),
);

function turn(
  input: Partial<Parameters<typeof runFlowTurn>[0]> & { text: string },
) {
  return runFlowTurn({
    flows: [leadFlow],
    stored: null,
    isConversationStart: false,
    runAction: okAction,
    now: () => NOW,
    ...input,
  });
}

describe("runFlowTurn (issue #494)", () => {
  it("starts the conversation-start flow and waits at the buttons", async () => {
    const result = await turn({ text: "hello", isConversationStart: true });
    expect(result).toMatchObject({
      outcome: "waiting",
      flowId: "flow_lead",
      texts: ["Welcome!", "What do you need?"],
      buttons: [
        { id: "quote", label: "Get a quote" },
        { id: "human", label: "Talk to a person" },
        { id: "other", label: "Something else" },
      ],
      changed: true,
      state: {
        flowId: "flow_lead",
        name: "Lead capture",
        nodeId: "menu",
        status: "waiting",
        variables: {},
        retries: 0,
        updatedAt: NOW.toISOString(),
      },
    });
  });

  it("does not start a conversation-start flow later in the conversation", async () => {
    const result = await turn({ text: "hello" });
    expect(result).toMatchObject({ outcome: "none", changed: false });
    expect(result.state).toBeNull();
  });

  it("follows the chosen button by label (any case) or by number", async () => {
    const byLabel = await turn({
      text: "  GET A QUOTE ",
      stored: waitingAt("menu"),
    });
    expect(byLabel).toMatchObject({
      outcome: "waiting",
      texts: ["Your name?"],
      buttons: [],
      state: { nodeId: "ask_name", status: "waiting" },
    });
    const byNumber = await turn({ text: "1", stored: waitingAt("menu") });
    expect(byNumber.state?.nodeId).toBe("ask_name");
  });

  it("hands back to the AI when the answer matches no button", async () => {
    const result = await turn({
      text: "what are your opening hours?",
      stored: waitingAt("menu"),
    });
    expect(result).toMatchObject({
      outcome: "ai",
      texts: [],
      state: { status: "handed_back", nodeId: "menu" },
      changed: true,
    });
  });

  it("hands back to the AI at an AI node", async () => {
    const result = await turn({
      text: "Something else",
      stored: waitingAt("menu"),
    });
    expect(result).toMatchObject({
      outcome: "ai",
      state: { status: "handed_back", nodeId: "to_ai" },
    });
  });

  it("hands off to a person at a handoff node", async () => {
    const result = await turn({
      text: "Talk to a person",
      stored: waitingAt("menu"),
    });
    expect(result).toMatchObject({
      outcome: "handoff",
      texts: [],
      state: { status: "handed_off", nodeId: "handoff" },
    });
  });

  it("saves answers to variables and uses them in later texts", async () => {
    const result = await turn({
      text: "  Sara  ",
      stored: waitingAt("ask_name"),
    });
    expect(result).toMatchObject({
      outcome: "waiting",
      texts: ["Thanks Sara, your email?"],
      saved: ["name"],
      state: { nodeId: "ask_email", variables: { name: "Sara" } },
    });
  });

  it("asks again after an invalid answer, then hands back to the AI", async () => {
    let stored = waitingAt("ask_email", { name: "Sara" });
    for (let attempt = 1; attempt <= FLOW_MAX_RETRIES; attempt += 1) {
      const result = await turn({ text: "not an email", stored });
      expect(result).toMatchObject({
        outcome: "waiting",
        texts: ["That email looks wrong, try again"],
        saved: [],
        state: { nodeId: "ask_email", retries: attempt },
      });
      stored = result.state as ConversationFlowState;
    }
    const gaveUp = await turn({ text: "still not", stored });
    expect(gaveUp).toMatchObject({
      outcome: "ai",
      state: { status: "handed_back", nodeId: "ask_email" },
    });
  });

  it("branches on a condition", async () => {
    const vip = await turn({
      text: "sara@vip.example.com",
      stored: waitingAt("ask_email", { name: "Sara" }),
    });
    expect(vip).toMatchObject({
      outcome: "completed",
      texts: ["VIP!"],
      state: {
        status: "completed",
        nodeId: "vip",
        variables: { name: "Sara", email: "sara@vip.example.com" },
      },
    });
  });

  it("runs an HTTP action with the variables and saves its result fields", async () => {
    okAction.mockClear();
    const result = await turn({
      text: "Sara@Example.com",
      stored: waitingAt("ask_email", { name: "Sara" }),
    });
    expect(okAction).toHaveBeenCalledWith({
      toolId: "tool_crm",
      variables: { name: "Sara", email: "sara@example.com" },
    });
    expect(result).toMatchObject({
      outcome: "completed",
      texts: ["Saved as L-42, Sara."],
      state: {
        status: "completed",
        variables: { crm_id: "L-42", email: "sara@example.com" },
      },
    });
    expect(result.state?.variables).not.toHaveProperty("crm_nested");
    expect(result.state?.variables).not.toHaveProperty("crm_bad key");
  });

  it("takes the failure exit when the action fails", async () => {
    const result = await turn({
      text: "sara@example.com",
      stored: waitingAt("ask_email", { name: "Sara" }),
      runAction: async () => ({ ok: false }),
    });
    expect(result).toMatchObject({
      outcome: "handoff",
      texts: ["A teammate will follow up."],
      state: { status: "handed_off", nodeId: "save_failed" },
    });
  });

  it("fails an HTTP node without a tool without calling anything", async () => {
    const runAction = vi.fn<
      (call: FlowActionCall) => Promise<FlowActionResult>
    >(async (_call: FlowActionCall): Promise<FlowActionResult> => ({
      ok: true,
    }));
    const noTool = flow({
      nodes: [
        { id: "s", type: "start", position: at, data: {} },
        { id: "h", type: "http", position: at, data: { toolId: null } },
        { id: "bad", type: "end", position: at, data: { text: "failed" } },
      ],
      edges: [edge("s", "h"), edge("h", "bad", "failure")],
    });
    const result = await turn({ flows: [noTool], text: "menu", runAction });
    expect(runAction).not.toHaveBeenCalled();
    expect(result).toMatchObject({ outcome: "completed", texts: ["failed"] });
  });

  it("stops a loop that never waits and hands back to the AI", async () => {
    const loop = flow({
      nodes: [
        { id: "s", type: "start", position: at, data: {} },
        { id: "m", type: "message", position: at, data: { text: "again" } },
      ],
      edges: [edge("s", "m"), edge("m", "m")],
    });
    const result = await turn({ flows: [loop], text: "menu" });
    // Nothing of the broken run is sent.
    expect(result).toMatchObject({ outcome: "ai", texts: [] });
  });

  it("caps the actions one turn runs, like a chat turn's tool calls", async () => {
    const runAction = vi.fn<
      (call: FlowActionCall) => Promise<FlowActionResult>
    >(async (_call: FlowActionCall): Promise<FlowActionResult> => ({
      ok: true,
    }));
    const loop = flow({
      nodes: [
        { id: "s", type: "start", position: at, data: {} },
        { id: "a", type: "http", position: at, data: { toolId: "t" } },
        { id: "e", type: "end", position: at, data: { text: "stopped" } },
      ],
      edges: [
        edge("s", "a"),
        edge("a", "a", "success"),
        edge("a", "e", "failure"),
      ],
    });
    const result = await turn({ flows: [loop], text: "menu", runAction });
    expect(runAction).toHaveBeenCalledTimes(5);
    expect(result).toMatchObject({ outcome: "completed", texts: ["stopped"] });
  });

  it("loops back to a menu and waits there again", async () => {
    const faq = flow({
      nodes: [
        { id: "s", type: "start", position: at, data: {} },
        {
          id: "m",
          type: "buttons",
          position: at,
          data: { text: "Pick one", buttons: [{ id: "h", label: "Hours" }] },
        },
        { id: "a", type: "message", position: at, data: { text: "9 to 5" } },
      ],
      edges: [edge("s", "m"), edge("m", "a", "h"), edge("a", "m")],
    });
    const first = await turn({ flows: [faq], text: "Menu please" });
    expect(first).toMatchObject({ outcome: "waiting", texts: ["Pick one"] });
    const second = await turn({
      flows: [faq],
      text: "hours",
      stored: first.state,
    });
    expect(second).toMatchObject({
      outcome: "waiting",
      texts: ["9 to 5", "Pick one"],
      buttons: [{ id: "h", label: "Hours" }],
      state: { nodeId: "m" },
    });
  });

  it("forgets a waiting state whose flow was removed or disabled", async () => {
    const removed = await turn({
      flows: [],
      text: "hi",
      stored: waitingAt("menu"),
    });
    expect(removed).toMatchObject({ outcome: "none", changed: true });
    expect(removed.state).toBeNull();
    const disabled = await turn({
      flows: [{ ...leadFlow, enabled: false }],
      text: "hi",
      stored: waitingAt("menu"),
    });
    expect(disabled).toMatchObject({ outcome: "none", changed: true });
  });

  it("leaves a finished run as it is when nothing triggers", async () => {
    const done: ConversationFlowState = {
      ...waitingAt("vip"),
      status: "completed",
    };
    const result = await turn({ text: "thanks", stored: done });
    expect(result).toMatchObject({ outcome: "none", changed: false });
    expect(result.state).toBe(done);
  });
});

describe("flow triggers (issue #494)", () => {
  const keyword = flow({
    id: "kw",
    trigger: { type: "keyword", keywords: ["حجز", "book"] },
    nodes: [{ id: "s", type: "start", position: at, data: {} }],
    edges: [],
  });
  const button = flow({
    id: "btn",
    trigger: { type: "button", label: "Book a visit" },
    nodes: [{ id: "s", type: "start", position: at, data: {} }],
    edges: [],
  });
  const start = flow({
    id: "start",
    trigger: { type: "conversation_start" },
    nodes: [{ id: "s", type: "start", position: at, data: {} }],
    edges: [],
  });
  const all = [start, keyword, button];

  it("matches whole keywords, Arabic forms normalized", () => {
    expect(findTriggeredFlow(all, "أُريد حَجْز موعد", false)?.id).toBe("kw");
    expect(findTriggeredFlow(all, "Can I BOOK?", false)?.id).toBe("kw");
    expect(findTriggeredFlow(all, "my booking", false)).toBeNull();
  });

  it("matches an Arabic keyword behind an attached article or particle", () => {
    for (const text of [
      "أريد الحجز",
      "وحجز موعد",
      "بحجز",
      "للحجز من فضلك",
      "وبالحجز",
      "فالحجز",
    ]) {
      expect(findTriggeredFlow(all, text, false)?.id).toBe("kw");
    }
    // Only a proclitic: other letters still make another word.
    expect(findTriggeredFlow(all, "تحجز", false)).toBeNull();
    expect(findTriggeredFlow(all, "استحجز", false)).toBeNull();
    // English keeps whole words.
    expect(findTriggeredFlow(all, "abook", false)).toBeNull();
  });

  it("prefers a starter button, then a keyword, then the conversation start", () => {
    expect(findTriggeredFlow(all, "book a visit", true)?.id).toBe("btn");
    expect(findTriggeredFlow(all, "book now", true)?.id).toBe("kw");
    expect(findTriggeredFlow(all, "hello", true)?.id).toBe("start");
  });

  it("never starts a disabled flow", () => {
    expect(
      findTriggeredFlow([{ ...keyword, enabled: false }], "book", false),
    ).toBeNull();
  });

  it("lists the enabled starter buttons", () => {
    expect(
      flowStarterLabels([...all, { ...button, id: "off", enabled: false }]),
    ).toEqual(["Book a visit"]);
  });
});

describe("flow answers and texts (issue #494)", () => {
  it("validates and normalizes answers", () => {
    expect(parseFlowAnswer("email", " A@B.co ")).toEqual({
      ok: true,
      value: "a@b.co",
    });
    expect(parseFlowAnswer("email", "a@b")).toEqual({ ok: false });
    expect(parseFlowAnswer("phone", "+966 (50) 123-4567")).toEqual({
      ok: true,
      value: "+966501234567",
    });
    expect(parseFlowAnswer("phone", "٠٥٠١٢٣٤٥٦٧")).toEqual({
      ok: true,
      value: "0501234567",
    });
    expect(parseFlowAnswer("phone", "12")).toEqual({ ok: false });
    expect(parseFlowAnswer("number", "٣٫٥")).toEqual({
      ok: true,
      value: "3.5",
    });
    expect(parseFlowAnswer("number", "three")).toEqual({ ok: false });
    expect(parseFlowAnswer("text", "   ")).toEqual({ ok: false });
    expect(parseFlowAnswer("text", "x".repeat(900))).toMatchObject({
      ok: true,
      value: "x".repeat(500),
    });
  });

  it("fills variables into texts; unknown ones are left empty", () => {
    expect(
      interpolateFlowText("Hi {{ name }}, {{missing}}!", { name: "Sara" }),
    ).toBe("Hi Sara, !");
  });

  it("normalizes Arabic letters, marks and digits", () => {
    expect(normalizeFlowText("  إِسْتِفْسَار  عن   الطلبـــات ")).toBe(
      "استفسار عن الطلبات",
    );
  });
});

// Nodes of other types are accepted by the runner as data, never as code.
const _typecheck: AgentFlowNode = {
  id: "x",
  type: "ai",
  position: at,
  data: {},
};
void _typecheck;
