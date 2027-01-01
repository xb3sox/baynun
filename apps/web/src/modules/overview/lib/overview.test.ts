import { describe, expect, it } from "vitest";

import { pathsConfig } from "~/config/paths";

import {
  ANALYTICS_PERIODS,
  computeDelta,
  countChange,
  formatCostPerReply,
  formatCount,
  formatDay,
  formatDuration,
  formatShare,
  formatTimeZone,
  parsePeriod,
  summarizeSeries,
} from "./format";
import {
  nextStep,
  setupComplete,
  setupProgress,
  setupSteps,
  stepBlocker,
  stepHref,
} from "./setup";

import type { SetupData } from "./setup";

const blank: SetupData = {
  agentCount: 0,
  agent: null,
  knowledge: { ready: 0, processing: 0 },
  previewed: false,
  published: false,
  widgetSeenAt: null,
  widgetOrigin: null,
  firstConversationAt: null,
  whatsappConnected: false,
};

describe("overview formatting", () => {
  it("reads only the supported periods", () => {
    expect(parsePeriod("30")).toBe(30);
    expect(parsePeriod("7")).toBe(7);
    expect(parsePeriod(["30", "7"])).toBe(30);
    expect(parsePeriod("14")).toBe(7);
    expect(parsePeriod(undefined)).toBe(7);
    // The Home stops at 30 days; Analytics also offers 90.
    expect(parsePeriod("90")).toBe(7);
    expect(parsePeriod("90", ANALYTICS_PERIODS)).toBe(90);
  });

  it("says how far a count moved in whole things", () => {
    expect(countChange(4, 2)).toEqual({ direction: "up", by: 2 });
    expect(countChange(1, 4)).toEqual({ direction: "down", by: 3 });
    expect(countChange(3, 3)).toEqual({ direction: "same", by: 0 });
    // From nothing is a real change; a period no longer kept is not.
    expect(countChange(2, 0)).toEqual({ direction: "up", by: 2 });
    expect(countChange(2, undefined)).toBeNull();
  });

  it("compares with the previous period as a signed whole percent", () => {
    expect(computeDelta(15, 10, "en")).toEqual({
      kind: "change",
      direction: "up",
      percent: "+50%",
    });
    expect(computeDelta(5, 10, "en")).toEqual({
      kind: "change",
      direction: "down",
      percent: "-50%",
    });
    expect(computeDelta(5, 10, "ar")).toMatchObject({
      percent: new Intl.NumberFormat("ar", {
        style: "percent",
        maximumFractionDigits: 0,
        signDisplay: "exceptZero",
      }).format(-0.5),
    });
    // Under half a percent rounds to no change.
    expect(computeDelta(1001, 1000, "en")).toEqual({ kind: "same" });
    expect(computeDelta(999, 1000, "en")).toEqual({ kind: "same" });
    // Exactly half a percent rounds away from zero, both ways.
    expect(computeDelta(1005, 1000, "en")).toMatchObject({ percent: "+1%" });
    expect(computeDelta(995, 1000, "en")).toMatchObject({ percent: "-1%" });
    expect(computeDelta(10, 10, "en")).toEqual({ kind: "same" });
    // Nothing before: no percent to show.
    expect(computeDelta(3, 0, "en")).toEqual({ kind: "new" });
    expect(computeDelta(0, 0, "en")).toBeNull();
  });

  it("formats counts and shares per locale, with no share for an empty base", () => {
    expect(formatCount(1234, "en")).toBe("1,234");
    expect(formatCount(1234, "ar")).toBe(
      new Intl.NumberFormat("ar").format(1234),
    );
    expect(formatShare(1, 3, "en")).toBe("33%");
    expect(formatShare(1, 3, "ar")).toBe(
      new Intl.NumberFormat("ar", {
        style: "percent",
        maximumFractionDigits: 0,
      }).format(1 / 3),
    );
    expect(formatShare(0, 0, "en")).toBeNull();
  });

  it("formats the average AI cost of a reply, none without replies", () => {
    expect(formatCostPerReply(0.0003, 2, "en")).toBe("$0.00015");
    expect(formatCostPerReply(1.5, 3, "en")).toBe("$0.5");
    expect(formatCostPerReply(0, 0, "en")).toBeNull();
  });

  it("formats UTC day keys without shifting to the local zone", () => {
    expect(formatDay("2030-06-09", "en")).toBe("Jun 9");
    expect(formatDay("2030-06-09", "en", "long")).toBe("Jun 9, 2030");
  });

  it("formats a duration in its largest whole unit (issue #519)", () => {
    expect(formatDuration(null, "en")).toBeNull();
    expect(formatDuration(0, "en")).toBe("0 sec");
    expect(formatDuration(45, "en")).toBe("45 sec");
    expect(formatDuration(300, "en")).toBe("5 min");
    expect(formatDuration(5400, "en")).toBe("1.5 hr");
    expect(formatDuration(50_400, "en")).toBe("14 hr");
    expect(formatDuration(129_600, "en")).toBe("1.5 days");
    expect(formatDuration(300, "ar")).toBe(
      new Intl.NumberFormat("ar", {
        style: "unit",
        unit: "minute",
        unitDisplay: "short",
        maximumFractionDigits: 0,
      }).format(5),
    );
  });

  it("names a time zone in the UI language, the id when unknown", () => {
    expect(formatTimeZone("Asia/Riyadh", "en")).toBe("Arabian Standard Time");
    expect(formatTimeZone("Asia/Riyadh", "ar")).not.toMatch(/[A-Za-z]/);
    expect(formatTimeZone("Not/AZone", "en")).toBe("Not/AZone");
  });

  it("summarises a series: total and the first busiest day", () => {
    expect(
      summarizeSeries([
        { date: "a", conversations: 1 },
        { date: "b", conversations: 3 },
        { date: "c", conversations: 3 },
      ]),
    ).toEqual({ total: 7, busiest: { date: "b", conversations: 3 } });
    expect(summarizeSeries([{ date: "a", conversations: 0 }])).toEqual({
      total: 0,
      busiest: null,
    });
  });
});

const step = (data: SetupData, id: string) =>
  setupSteps(data).find((s) => s.id === id);

describe("setup steps", () => {
  const withAgent = {
    ...blank,
    agentCount: 1,
    agent: { id: "a", name: "Bot" },
  };
  const ready: SetupData = {
    ...withAgent,
    knowledge: { ready: 1, processing: 0 },
    previewed: true,
    published: true,
  };

  it("starts with nothing done: five steps, then WhatsApp as optional", () => {
    const steps = setupSteps(blank);
    expect(steps.map((s) => [s.id, s.state, s.optional])).toEqual([
      ["create", "todo", false],
      ["knowledge", "todo", false],
      ["preview", "todo", false],
      ["live", "todo", false],
      ["conversation", "todo", false],
      ["whatsapp", "todo", true],
    ]);
    expect(setupProgress(steps)).toEqual({ done: 0, total: 5 });
    expect(setupComplete(steps)).toBe(false);
  });

  it("asks for knowledge after the agent exists, and waits for a customer after publishing", () => {
    const steps = setupSteps({ ...withAgent, published: true });
    expect(steps.map((s) => [s.state, s.done])).toEqual([
      ["done", true],
      ["needs-knowledge", false],
      ["todo", false],
      ["done", true],
      ["waiting", false],
      ["todo", false],
    ]);
    expect(setupProgress(steps)).toEqual({ done: 2, total: 5 });
  });

  it("says sources are still processing instead of asking for knowledge", () => {
    expect(
      step(
        { ...withAgent, knowledge: { ready: 0, processing: 1 } },
        "knowledge",
      ),
    ).toEqual({
      id: "knowledge",
      done: false,
      optional: false,
      state: "processing",
    });
  });

  it("counts publishing as live: the chat link answers from then on", () => {
    const origin = "https://shop.example.sa";
    // Not before a publish: a draft answers nobody.
    expect(step({ ...withAgent, widgetOrigin: origin }, "live")?.state).toBe(
      "todo",
    );
    const live = { id: "live", done: true, optional: false, state: "done" };
    expect(step(ready, "live")).toEqual(live);
    expect(step({ ...ready, widgetOrigin: origin }, "live")).toEqual(live);
  });

  it("tracks the first real conversation on its own", () => {
    expect(step(withAgent, "conversation")?.state).toBe("todo");
    expect(step(ready, "conversation")?.state).toBe("waiting");
    expect(
      step(
        { ...ready, firstConversationAt: "2030-01-01T00:00:00.000Z" },
        "conversation",
      ),
    ).toEqual({
      id: "conversation",
      done: true,
      optional: false,
      state: "done",
    });
  });

  it("tracks WhatsApp as optional: connected numbers count once published", () => {
    expect(step({ ...withAgent, whatsappConnected: true }, "whatsapp")).toEqual(
      { id: "whatsapp", done: false, optional: true, state: "waiting" },
    );
    expect(step({ ...ready, whatsappConnected: true }, "whatsapp")).toEqual({
      id: "whatsapp",
      done: true,
      optional: true,
      state: "done",
    });
    // Optional: never in the count, even when done.
    expect(
      setupProgress(setupSteps({ ...ready, whatsappConnected: true })),
    ).toEqual({ done: 4, total: 5 });
  });

  it("is complete once the agent is live and a customer wrote, WhatsApp or not", () => {
    const steps = setupSteps({
      ...ready,
      widgetOrigin: "https://shop.example.sa",
      firstConversationAt: "2030-01-01T00:00:00.000Z",
    });
    expect(setupProgress(steps)).toEqual({ done: 5, total: 5 });
    expect(steps.find((s) => s.id === "whatsapp")?.done).toBe(false);
    expect(setupComplete(steps)).toBe(true);
  });

  it("needs the first real conversation before it is complete", () => {
    expect(
      setupComplete(
        setupSteps({ ...ready, widgetOrigin: "https://shop.example.sa" }),
      ),
    ).toBe(false);
  });

  it("is complete without the website: a customer who writes is enough", () => {
    const steps = setupSteps({
      ...ready,
      firstConversationAt: "2030-01-01T00:00:00.000Z",
    });
    expect(setupComplete(steps)).toBe(true);
  });
});

const nextId = (data: SetupData) => nextStep(setupSteps(data))?.id;

describe("what to do next", () => {
  const paths = pathsConfig.dashboard.organization("acme");
  const setupPath = "/setup/acme";
  const agent = { id: "a", name: "Bot" };
  const data: SetupData = { ...blank, agentCount: 1, agent };
  const href = (setup: SetupData, id: string) => {
    const found = step(setup, id);
    return found && stepHref(found, setup.agent?.id, paths, setupPath);
  };

  it("goes on while sources are being read, and waits when only they are left", () => {
    const processing = { ready: 0, processing: 1 };
    expect(nextId(blank)).toBe("create");
    expect(nextId(data)).toBe("knowledge");
    expect(nextId({ ...data, knowledge: processing })).toBe("preview");
    expect(
      nextId({
        ...data,
        knowledge: processing,
        previewed: true,
        published: true,
        firstConversationAt: "2030-01-01T00:00:00.000Z",
      }),
    ).toBe("knowledge");
  });

  it("opens each step where it is done", () => {
    expect(href(blank, "create")).toBe(setupPath);
    expect(href(blank, "live")).toBeNull();
    expect(href(data, "create")).toBeNull();
    expect(href(data, "knowledge")).toBe(paths.agents.knowledge("a"));
    expect(href(data, "preview")).toBe("/setup/acme?step=preview&agent=a");
    expect(href(data, "live")).toBe("/setup/acme?step=live&agent=a");
    expect(href(data, "conversation")).toBeNull();
    expect(href({ ...data, published: true }, "conversation")).toBe(
      paths.agents.deploy("a"),
    );
    expect(
      href({ ...data, knowledge: { ready: 0, processing: 1 } }, "knowledge"),
    ).toBeNull();
  });

  it("offers nobody a step their role cannot do", () => {
    expect(stepBlocker("live", "owner")).toBeNull();
    expect(stepBlocker("live", "admin")).toBe("owner");
    expect(stepBlocker("live", "member")).toBe("owner");
    expect(stepBlocker("knowledge", "admin")).toBeNull();
    expect(stepBlocker("knowledge", "member")).toBe("admin");
  });
});
