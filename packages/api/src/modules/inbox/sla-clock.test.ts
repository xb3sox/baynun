import { describe, expect, it } from "vitest";

import {
  addBusinessMinutes,
  businessMsBetween,
  isOpenAt,
  pickSlaPolicy,
  slaCalendar,
  slaInstances,
  slaState,
  slaSummary,
} from "./sla-clock";

import type { SlaCalendar, SlaInstance } from "./sla-clock";
import type { AgentBusinessHours } from "@workspace/db/schema";

/**
 * SLA clock (issue #521): business-hours math and target states, on a fake
 * clock (every instant is fixed; nothing reads `Date.now()`).
 *
 * Asia/Riyadh is UTC+3 all year (no DST). The Saudi week works Sunday to
 * Thursday, 09:00-17:00; Friday and Saturday are closed. America/New_York
 * covers both DST changes (2025-03-09 spring forward, 2025-11-02 fall back).
 */

const RIYADH = "Asia/Riyadh";
const NEW_YORK = "America/New_York";
const MIN = 60_000;
const HOUR = 60 * MIN;

type Slot = AgentBusinessHours["schedule"][number];

const slot = (dayOfWeek: number, startTime: string, endTime: string): Slot => ({
  dayOfWeek,
  startTime,
  endTime,
});

const hours = (
  schedule: Slot[],
  timezone = RIYADH,
  enabled = true,
): AgentBusinessHours => ({ enabled, timezone, schedule });

/** Sunday..Thursday 09:00-17:00. */
const SAUDI_WEEK = [0, 1, 2, 3, 4].map((day) => slot(day, "09:00", "17:00"));

const riyadh = slaCalendar(hours(SAUDI_WEEK), {
  businessHoursOnly: true,
  fallbackTimeZone: RIYADH,
});

/** Riyadh wall time (UTC+3) as an instant. */
const ksa = (local: string) => new Date(`${local}+03:00`);

// 2025-01-15 is a Wednesday.
const WED_1000 = ksa("2025-01-15T10:00:00");

function policy(
  id: string,
  rule: Partial<{
    priorities: string[];
    channels: string[];
    labelIds: string[];
    enabled: boolean;
  }>,
) {
  return {
    id,
    enabled: rule.enabled ?? true,
    priorities: rule.priorities ?? [],
    channels: rule.channels ?? [],
    labelIds: rule.labelIds ?? [],
  };
}

const byTarget = (list: SlaInstance[], target: SlaInstance["target"]) =>
  list.filter((item) => item.target === target);

describe("slaCalendar", () => {
  it("counts around the clock when the policy ignores business hours", () => {
    const cal = slaCalendar(hours(SAUDI_WEEK), {
      businessHoursOnly: false,
      fallbackTimeZone: RIYADH,
    });
    expect(cal.week).toBeNull();
    const friday = ksa("2025-01-17T12:00:00");
    expect(addBusinessMinutes(friday, 90, cal)).toEqual(
      new Date(friday.getTime() + 90 * MIN),
    );
  });

  it("counts around the clock when the agent has no business hours", () => {
    for (const config of [null, undefined, hours(SAUDI_WEEK, RIYADH, false)]) {
      const cal = slaCalendar(config, {
        businessHoursOnly: true,
        fallbackTimeZone: RIYADH,
      });
      expect(cal.week).toBeNull();
    }
  });

  it("an enabled schedule with no usable window cannot stop the clock forever", () => {
    const cal = slaCalendar(hours([slot(3, "10:00", "09:00")]), {
      businessHoursOnly: true,
      fallbackTimeZone: RIYADH,
    });
    expect(cal.week).toBeNull();
  });

  it("falls back to the workspace time zone for an unknown agent zone", () => {
    const cal = slaCalendar(hours(SAUDI_WEEK, "Mars/Olympus"), {
      businessHoursOnly: true,
      fallbackTimeZone: RIYADH,
    });
    expect(cal.timeZone).toBe(RIYADH);
  });
});

describe("addBusinessMinutes (Asia/Riyadh, Sun-Thu 09:00-17:00)", () => {
  it("adds inside one window", () => {
    expect(addBusinessMinutes(WED_1000, 60, riyadh)).toEqual(
      ksa("2025-01-15T11:00:00"),
    );
  });

  it("a deadline at closing time stays on that day", () => {
    expect(addBusinessMinutes(ksa("2025-01-15T16:00:00"), 60, riyadh)).toEqual(
      ksa("2025-01-15T17:00:00"),
    );
  });

  it("stops overnight and resumes at the next opening", () => {
    expect(addBusinessMinutes(ksa("2025-01-15T16:30:00"), 60, riyadh)).toEqual(
      ksa("2025-01-16T09:30:00"),
    );
  });

  it("skips the weekend (Friday and Saturday)", () => {
    // Thursday 16:00 + 2h: 1h on Thursday, 1h on Sunday.
    expect(addBusinessMinutes(ksa("2025-01-16T16:00:00"), 120, riyadh)).toEqual(
      ksa("2025-01-19T10:00:00"),
    );
  });

  it("a clock started before opening or on the weekend starts at opening", () => {
    expect(addBusinessMinutes(ksa("2025-01-15T07:00:00"), 30, riyadh)).toEqual(
      ksa("2025-01-15T09:30:00"),
    );
    expect(addBusinessMinutes(ksa("2025-01-17T12:00:00"), 30, riyadh)).toEqual(
      ksa("2025-01-19T09:30:00"),
    );
  });

  it("joins windows that meet at midnight (Thu 20:00-24:00, Fri 00:00-02:00)", () => {
    const night = slaCalendar(
      hours([slot(4, "20:00", "24:00"), slot(5, "00:00", "02:00")]),
      { businessHoursOnly: true, fallbackTimeZone: RIYADH },
    );
    expect(addBusinessMinutes(ksa("2025-01-16T23:30:00"), 60, night)).toEqual(
      ksa("2025-01-17T00:30:00"),
    );
    // Past Friday 02:00 the next window is the following Thursday 20:00.
    expect(addBusinessMinutes(ksa("2025-01-17T01:30:00"), 60, night)).toEqual(
      ksa("2025-01-23T20:30:00"),
    );
  });

  it("merges overlapping windows on the same day", () => {
    const overlap = slaCalendar(
      hours([slot(3, "09:00", "12:00"), slot(3, "11:00", "13:00")]),
      { businessHoursOnly: true, fallbackTimeZone: RIYADH },
    );
    expect(
      businessMsBetween(
        ksa("2025-01-15T00:00:00"),
        ksa("2025-01-16T00:00:00"),
        overlap,
      ),
    ).toBe(4 * HOUR);
  });

  it("zero minutes is the start itself", () => {
    expect(addBusinessMinutes(WED_1000, 0, riyadh)).toEqual(WED_1000);
  });
});

describe("businessMsBetween and isOpenAt (Asia/Riyadh)", () => {
  it("counts only open time across the night", () => {
    expect(
      businessMsBetween(
        ksa("2025-01-15T16:00:00"),
        ksa("2025-01-16T10:00:00"),
        riyadh,
      ),
    ).toBe(2 * HOUR);
  });

  it("counts nothing over the weekend and nothing backwards", () => {
    expect(
      businessMsBetween(
        ksa("2025-01-17T00:00:00"),
        ksa("2025-01-19T00:00:00"),
        riyadh,
      ),
    ).toBe(0);
    expect(
      businessMsBetween(WED_1000, ksa("2025-01-15T09:00:00"), riyadh),
    ).toBe(0);
  });

  it("knows when the clock runs", () => {
    expect(isOpenAt(WED_1000, riyadh)).toBe(true);
    expect(isOpenAt(ksa("2025-01-15T17:00:00"), riyadh)).toBe(false);
    expect(isOpenAt(ksa("2025-01-17T10:00:00"), riyadh)).toBe(false);
    expect(
      isOpenAt(ksa("2025-01-17T10:00:00"), { timeZone: RIYADH, week: null }),
    ).toBe(true);
  });
});

describe("DST (America/New_York)", () => {
  const allDay = slaCalendar(
    hours(
      [0, 1, 2, 3, 4, 5, 6].map((day) => slot(day, "00:00", "24:00")),
      NEW_YORK,
    ),
    { businessHoursOnly: true, fallbackTimeZone: RIYADH },
  );
  const weekdays = slaCalendar(
    hours(
      [1, 2, 3, 4, 5].map((day) => slot(day, "09:00", "17:00")),
      NEW_YORK,
    ),
    { businessHoursOnly: true, fallbackTimeZone: RIYADH },
  );

  it("a local day is 23 hours when clocks spring forward", () => {
    // 2025-03-09 00:00 EST (05:00Z) to 2025-03-10 00:00 EDT (04:00Z).
    expect(
      businessMsBetween(
        new Date("2025-03-09T05:00:00Z"),
        new Date("2025-03-10T04:00:00Z"),
        allDay,
      ),
    ).toBe(23 * HOUR);
  });

  it("a local day is 25 hours when clocks fall back", () => {
    // 2025-11-02 00:00 EDT (04:00Z) to 2025-11-03 00:00 EST (05:00Z).
    expect(
      businessMsBetween(
        new Date("2025-11-02T04:00:00Z"),
        new Date("2025-11-03T05:00:00Z"),
        allDay,
      ),
    ).toBe(25 * HOUR);
  });

  it("opening hours follow the local clock across the change", () => {
    // Friday 2025-03-07 16:00 EST (21:00Z) + 2h: 1h Friday, then Monday
    // 09:00 EDT (13:00Z) + 1h, one hour earlier in UTC than before the change.
    expect(
      addBusinessMinutes(new Date("2025-03-07T21:00:00Z"), 120, weekdays),
    ).toEqual(new Date("2025-03-10T14:00:00Z"));
  });
});

describe("slaInstances and slaState (fake clock)", () => {
  const targets = {
    firstResponseMinutes: 60,
    nextResponseMinutes: 30,
    resolutionMinutes: 8 * 60,
  };
  const startedAt = ksa("2025-01-15T16:30:00");

  it("first response: running, at risk at 80%, breached at the deadline", () => {
    const [first] = byTarget(
      slaInstances({
        startedAt,
        endedAt: null,
        targets,
        messages: [],
        calendar: riyadh,
      }),
      "first_response",
    );
    expect(first?.dueAt).toEqual(ksa("2025-01-16T09:30:00"));
    // 48 of 60 business minutes: 30 on Wednesday, 18 on Thursday.
    expect(first?.nearAt).toEqual(ksa("2025-01-16T09:18:00"));
    expect(slaState(first!, ksa("2025-01-15T20:00:00"))).toBe("running");
    expect(slaState(first!, ksa("2025-01-16T09:20:00"))).toBe("at_risk");
    expect(slaState(first!, ksa("2025-01-16T09:30:00"))).toBe("breached");
  });

  it("first response: a staff reply by the deadline is met, after it is missed", () => {
    const met = slaInstances({
      startedAt,
      endedAt: null,
      targets,
      messages: [{ senderType: "human", at: ksa("2025-01-16T09:30:00") }],
      calendar: riyadh,
    });
    expect(
      slaState(byTarget(met, "first_response")[0]!, ksa("2025-01-20T00:00:00")),
    ).toBe("met");
    const late = slaInstances({
      startedAt,
      endedAt: null,
      targets,
      messages: [{ senderType: "human", at: ksa("2025-01-16T09:31:00") }],
      calendar: riyadh,
    });
    expect(
      slaState(
        byTarget(late, "first_response")[0]!,
        ksa("2025-01-16T09:31:00"),
      ),
    ).toBe("breached");
  });

  it("next response: each visitor message after a staff reply starts one wait", () => {
    const list = slaInstances({
      startedAt: WED_1000,
      endedAt: null,
      targets,
      messages: [
        { senderType: "visitor", at: ksa("2025-01-15T10:01:00") },
        { senderType: "human", at: ksa("2025-01-15T10:05:00") },
        { senderType: "visitor", at: ksa("2025-01-15T10:10:00") },
        { senderType: "visitor", at: ksa("2025-01-15T10:12:00") },
        { senderType: "human", at: ksa("2025-01-15T10:50:00") },
        { senderType: "visitor", at: ksa("2025-01-15T16:50:00") },
      ],
      calendar: riyadh,
    });
    const waits = byTarget(list, "next_response");
    expect(waits.map((w) => w.startedAt)).toEqual([
      ksa("2025-01-15T10:10:00"),
      ksa("2025-01-15T16:50:00"),
    ]);
    // 40 minutes against a 30-minute target.
    expect(slaState(waits[0]!, ksa("2025-01-15T11:00:00"))).toBe("breached");
    // The open wait pauses overnight: due Thursday 09:20.
    expect(waits[1]?.dueAt).toEqual(ksa("2025-01-16T09:20:00"));
    expect(slaState(waits[1]!, ksa("2025-01-16T08:00:00"))).toBe("running");
  });

  it("resolution is met when the cycle ends in time", () => {
    const list = slaInstances({
      startedAt: WED_1000,
      endedAt: ksa("2025-01-15T12:00:00"),
      targets,
      messages: [{ senderType: "human", at: ksa("2025-01-15T10:05:00") }],
      calendar: riyadh,
    });
    expect(
      slaState(byTarget(list, "resolution")[0]!, ksa("2025-01-16T12:00:00")),
    ).toBe("met");
  });

  it("a cycle that ends before a deadline cancels the target; after it, the target is missed", () => {
    const early = slaInstances({
      startedAt: WED_1000,
      endedAt: ksa("2025-01-15T10:20:00"),
      targets,
      messages: [],
      calendar: riyadh,
    });
    expect(
      slaState(
        byTarget(early, "first_response")[0]!,
        ksa("2025-01-20T00:00:00"),
      ),
    ).toBe("cancelled");
    const late = slaInstances({
      startedAt: WED_1000,
      endedAt: ksa("2025-01-15T12:00:00"),
      targets,
      messages: [],
      calendar: riyadh,
    });
    expect(
      slaState(
        byTarget(late, "first_response")[0]!,
        ksa("2025-01-20T00:00:00"),
      ),
    ).toBe("breached");
  });

  it("only targets the policy sets are tracked", () => {
    const list = slaInstances({
      startedAt: WED_1000,
      endedAt: null,
      targets: {
        firstResponseMinutes: null,
        nextResponseMinutes: null,
        resolutionMinutes: 120,
      },
      messages: [{ senderType: "visitor", at: WED_1000 }],
      calendar: riyadh,
    });
    expect(list.map((item) => item.target)).toEqual(["resolution"]);
  });

  it("a cycle that starts already answered (late match) tracks no first response; waits run from the start", () => {
    const answeredAt = ksa("2025-01-15T09:30:00");
    const list = slaInstances({
      startedAt: WED_1000,
      endedAt: null,
      answeredAt,
      targets,
      messages: [
        { senderType: "human", at: answeredAt },
        // Unanswered when the policy applied: the wait counts from then.
        { senderType: "visitor", at: ksa("2025-01-15T09:40:00") },
        { senderType: "human", at: ksa("2025-01-15T10:20:00") },
        { senderType: "visitor", at: ksa("2025-01-15T10:30:00") },
      ],
      calendar: riyadh,
    });
    expect(byTarget(list, "first_response")).toEqual([]);
    const waits = byTarget(list, "next_response");
    expect(waits.map((w) => [w.startedAt, w.completedAt])).toEqual([
      [WED_1000, ksa("2025-01-15T10:20:00")],
      [ksa("2025-01-15T10:30:00"), null],
    ]);
    expect(slaState(waits[0]!, ksa("2025-01-15T12:00:00"))).toBe("met");
    expect(byTarget(list, "resolution")[0]?.startedAt).toEqual(WED_1000);

    // Answered with nothing pending: no wait until the customer writes.
    const quiet = slaInstances({
      startedAt: WED_1000,
      endedAt: null,
      answeredAt,
      targets,
      messages: [{ senderType: "human", at: answeredAt }],
      calendar: riyadh,
    });
    expect(quiet.map((item) => item.target)).toEqual(["resolution"]);
  });
});

describe("slaSummary", () => {
  const calendar: SlaCalendar = riyadh;

  it("shows the most urgent running target with business time left", () => {
    const list = slaInstances({
      startedAt: ksa("2025-01-15T16:30:00"),
      endedAt: null,
      targets: {
        firstResponseMinutes: 60,
        nextResponseMinutes: null,
        resolutionMinutes: 600,
      },
      messages: [],
      calendar,
    });
    // Wednesday 16:40: 20 minutes until close, 30 on Thursday morning.
    const summary = slaSummary(list, ksa("2025-01-15T16:40:00"), calendar);
    expect(summary).toMatchObject({
      target: "first_response",
      state: "running",
      dueAt: ksa("2025-01-16T09:30:00"),
      remainingMs: 50 * MIN,
      paused: false,
    });
    // Overnight the clock is paused and the business time left unchanged.
    expect(
      slaSummary(list, ksa("2025-01-15T22:00:00"), calendar),
    ).toMatchObject({ remainingMs: 30 * MIN, paused: true });
    // Overdue: negative business time.
    expect(
      slaSummary(list, ksa("2025-01-16T10:00:00"), calendar),
    ).toMatchObject({ state: "breached", remainingMs: -30 * MIN });
  });

  it("is null when nothing is running", () => {
    const list = slaInstances({
      startedAt: WED_1000,
      endedAt: ksa("2025-01-15T11:00:00"),
      targets: {
        firstResponseMinutes: 60,
        nextResponseMinutes: null,
        resolutionMinutes: 600,
      },
      messages: [{ senderType: "human", at: ksa("2025-01-15T10:30:00") }],
      calendar,
    });
    expect(slaSummary(list, ksa("2025-01-15T12:00:00"), calendar)).toBeNull();
  });
});

describe("pickSlaPolicy", () => {
  const conversation = {
    priority: "urgent",
    channel: "whatsapp",
    labelIds: ["vip"],
  };

  it("takes the first enabled policy whose every rule matches", () => {
    expect(
      pickSlaPolicy(
        [
          policy("disabled", { enabled: false }),
          policy("email", { channels: ["email"] }),
          policy("vip-low", { labelIds: ["vip"], priorities: ["low"] }),
          policy("vip-urgent", {
            labelIds: ["vip", "x"],
            priorities: ["urgent"],
          }),
          policy("catch-all", {}),
        ],
        conversation,
      )?.id,
    ).toBe("vip-urgent");
  });

  it("an empty rule matches any value; no match is null", () => {
    expect(pickSlaPolicy([policy("any", {})], conversation)?.id).toBe("any");
    expect(
      pickSlaPolicy([policy("web", { channels: ["widget"] })], conversation),
    ).toBeNull();
  });
});
