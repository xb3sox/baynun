import { describe, expect, it } from "vitest";

import { APPOINTMENT_TRANSITIONS } from "@workspace/shared/constants";

import {
  allowedActions,
  APPOINTMENT_STATUSES,
  appointmentStatusTone,
  canConfirmDirectly,
  effectiveTime,
  groupAppointments,
  isAiReadTime,
  isConfirmedAppointment,
  isTimeUnchecked,
  needsNewTime,
  overflowActions,
  primaryAction,
  primaryLabelKey,
} from "./state";

import type { AppointmentStatus } from "./state";

const confirmKey = (
  appointment: Parameters<typeof primaryLabelKey>[0],
  now: number,
) => primaryLabelKey(appointment, "confirm", now);

describe("allowedActions", () => {
  it("allows exactly what the shared transition table allows", () => {
    for (const status of APPOINTMENT_STATUSES) {
      const allowed = allowedActions(status);
      for (const [action, rule] of Object.entries(APPOINTMENT_TRANSITIONS)) {
        expect(allowed[action as keyof typeof allowed]).toBe(
          (rule.from as readonly string[]).includes(status),
        );
      }
    }
  });

  it("matches the documented rules for the common states", () => {
    expect(allowedActions("requested")).toEqual({
      confirm: true,
      reschedule: true,
      reject: true,
      cancel: true,
      complete: false,
    });
    expect(allowedActions("confirmed")).toEqual({
      confirm: false,
      reschedule: true,
      reject: false,
      cancel: true,
      complete: true,
    });
  });

  it("allows nothing from a final status", () => {
    for (const status of ["rejected", "cancelled", "completed"] as const) {
      expect(Object.values(allowedActions(status))).not.toContain(true);
    }
  });
});

describe("status presentation", () => {
  it("gives every status one tone of the shared status badge (#289)", () => {
    for (const status of APPOINTMENT_STATUSES) {
      expect(appointmentStatusTone(status)).toBeTruthy();
    }
    // Amber waits for staff, green is agreed, grey is over.
    expect(appointmentStatusTone("requested")).toBe("warning");
    expect(appointmentStatusTone("rescheduled")).toBe("warning");
    expect(appointmentStatusTone("confirmed")).toBe("success");
    for (const status of ["rejected", "cancelled", "completed"] as const) {
      expect(appointmentStatusTone(status)).toBe("neutral");
    }
  });

  it("calls it a request until it is confirmed", () => {
    expect(isConfirmedAppointment("requested")).toBe(false);
    expect(isConfirmedAppointment("rescheduled")).toBe(false);
    expect(isConfirmedAppointment("confirmed")).toBe(true);
    expect(isConfirmedAppointment("completed")).toBe(true);
  });
});

const NOW = new Date("2026-12-10T12:00:00Z").getTime();
const make = (
  id: string,
  status: AppointmentStatus,
  requestedAt: string | null,
  extra: { confirmedAt?: string | null; createdAt?: string } = {},
) => ({
  id,
  status,
  requestedAt,
  confirmedAt: extra.confirmedAt ?? null,
  createdAt: extra.createdAt ?? "2026-12-01T00:00:00Z",
});

describe("effectiveTime", () => {
  it("prefers the confirmed time", () => {
    expect(
      effectiveTime(
        make("a", "confirmed", "2026-12-11T10:00:00Z", {
          confirmedAt: "2026-12-12T10:00:00Z",
        }),
      ),
    ).toBe("2026-12-12T10:00:00Z");
    expect(effectiveTime(make("a", "requested", null))).toBeNull();
  });
});

const ids = (groups: ReturnType<typeof groupAppointments>) =>
  groups.map((group) => group.id);

describe("groupAppointments", () => {
  it("puts every request in one group: soonest first, then no time, longest wait first", () => {
    const groups = groupAppointments(
      [
        make("late", "requested", "2026-12-20T10:00:00Z"),
        make("none-new", "requested", null, {
          createdAt: "2026-12-05T00:00:00Z",
        }),
        make("moved", "rescheduled", "2026-12-11T10:00:00Z"),
        make("none-old", "requested", null, {
          createdAt: "2026-12-02T00:00:00Z",
        }),
        // Nobody answered in time: it still waits for staff.
        make("missed", "requested", "2026-12-01T10:00:00Z"),
      ],
      NOW,
    );
    expect(ids(groups)).toEqual(["toConfirm"]);
    expect(groups[0]?.items.map((a) => a.id)).toEqual([
      "missed",
      "moved",
      "late",
      "none-old",
      "none-new",
    ]);
  });

  it("splits confirmed ones by the clock, soonest and oldest first", () => {
    const groups = groupAppointments(
      [
        make("later", "confirmed", "2026-12-20T10:00:00Z"),
        make("yesterday", "confirmed", "2026-12-09T10:00:00Z"),
        make("soon", "confirmed", "2026-12-11T10:00:00Z"),
        make("last-week", "confirmed", "2026-12-03T10:00:00Z"),
      ],
      NOW,
    );
    expect(ids(groups)).toEqual(["upcoming", "past"]);
    expect(groups[0]?.items.map((a) => a.id)).toEqual(["soon", "later"]);
    expect(groups[1]?.items.map((a) => a.id)).toEqual([
      "last-week",
      "yesterday",
    ]);
  });

  it("closes what is over, whatever its time, latest first", () => {
    const groups = groupAppointments(
      [
        make("cancelled-future", "cancelled", "2026-12-30T10:00:00Z"),
        make("done", "completed", "2026-12-09T10:00:00Z"),
        make("rejected-none", "rejected", null),
      ],
      NOW,
    );
    expect(ids(groups)).toEqual(["closed"]);
    expect(groups[0]?.items.map((a) => a.id)).toEqual([
      "cancelled-future",
      "done",
      "rejected-none",
    ]);
  });

  it("orders the groups by what staff do next", () => {
    const groups = groupAppointments(
      [
        make("closed", "completed", "2026-12-09T10:00:00Z"),
        make("past", "confirmed", "2026-12-09T10:00:00Z"),
        make("upcoming", "confirmed", "2026-12-11T10:00:00Z"),
        make("new", "requested", null),
      ],
      NOW,
    );
    expect(ids(groups)).toEqual(["toConfirm", "upcoming", "past", "closed"]);
  });

  it("uses the confirmed time over the requested one", () => {
    const groups = groupAppointments(
      [
        make("moved", "confirmed", "2026-12-01T10:00:00Z", {
          confirmedAt: "2026-12-15T10:00:00Z",
        }),
      ],
      NOW,
    );
    expect(ids(groups)).toEqual(["upcoming"]);
  });

  it("returns no groups for an empty list", () => {
    expect(groupAppointments([], NOW)).toEqual([]);
  });
});

describe("AI-read times (issue #201)", () => {
  const base = {
    status: "requested" as AppointmentStatus,
    createdAt: "2026-12-01T09:00:00Z",
  };
  const ai = {
    ...base,
    requestedAt: "2026-12-02T14:00:00Z",
    requestedAtSource: "ai" as const,
    confirmedAt: null,
  };

  it("labels the requested time as the AI's reading until staff set one", () => {
    expect(isAiReadTime(ai)).toBe(true);
    expect(isAiReadTime({ ...ai, confirmedAt: "2026-12-02T15:00:00Z" })).toBe(
      false,
    );
    expect(
      isAiReadTime({ ...ai, requestedAt: null, requestedAtSource: null }),
    ).toBe(false);
    expect(isAiReadTime({ ...ai, requestedAtSource: null })).toBe(false);
  });

  it("asks to check it only while it can still be confirmed", () => {
    const before = Date.parse("2026-12-01T00:00:00Z");
    const after = Date.parse("2027-01-01T00:00:00Z");
    expect(isTimeUnchecked(ai, before)).toBe(true);
    // Gone, set by staff, or closed: another line says what matters.
    expect(isTimeUnchecked(ai, after)).toBe(false);
    expect(
      isTimeUnchecked({ ...ai, confirmedAt: "2026-12-02T15:00:00Z" }, before),
    ).toBe(false);
    expect(isTimeUnchecked({ ...ai, status: "cancelled" }, before)).toBe(false);
  });

  it("never confirms an AI-read time in one click", () => {
    const before = Date.parse("2026-12-01T00:00:00Z");
    expect(canConfirmDirectly(ai, before)).toBe(false);
    expect(canConfirmDirectly({ ...ai, requestedAt: null }, before)).toBe(
      false,
    );
    const moved = {
      ...ai,
      status: "rescheduled",
      confirmedAt: "2026-12-02T15:00:00Z",
    } as const;
    expect(canConfirmDirectly(moved, before)).toBe(true);
    // Its time is gone: staff pick another one first.
    expect(canConfirmDirectly(moved, Date.parse("2026-12-03T00:00:00Z"))).toBe(
      false,
    );
  });

  it("asks for a time when there is none ahead to confirm", () => {
    const before = Date.parse("2026-12-01T00:00:00Z");
    const after = Date.parse("2027-01-15T00:00:00Z");
    expect(confirmKey(ai, before)).toBe("appointments.actions.confirm");
    expect(confirmKey(ai, after)).toBe("appointments.setTime");
    expect(confirmKey({ ...ai, requestedAt: null }, before)).toBe(
      "appointments.setTime",
    );
    // A confirmed one that is over is completed, not moved.
    const over = make("a", "confirmed", "2026-12-02T15:00:00Z");
    expect(needsNewTime(over, after)).toBe(false);
    expect(primaryLabelKey(over, "complete", after)).toBe(
      "appointments.actions.complete",
    );
  });
});

describe("primaryAction / overflowActions (#289 compact rows)", () => {
  const AHEAD = "2026-12-20T10:00:00Z";
  const GONE = "2026-12-01T10:00:00Z";
  /** Every status with a time ahead, a time gone and no time. */
  const all = APPOINTMENT_STATUSES.flatMap((status) =>
    [AHEAD, GONE, null].map((time) => make("a", status, time)),
  );

  it("offers one forward move, and only when allowed", () => {
    for (const time of [AHEAD, GONE, null]) {
      expect(primaryAction(make("a", "requested", time), NOW)).toBe("confirm");
      expect(primaryAction(make("a", "rescheduled", time), NOW)).toBe(
        "confirm",
      );
      for (const status of ["rejected", "cancelled", "completed"] as const) {
        expect(primaryAction(make("a", status, time), NOW)).toBeUndefined();
      }
    }
    for (const appointment of all) {
      const primary = primaryAction(appointment, NOW);
      if (primary)
        expect(allowedActions(appointment.status)[primary]).toBe(true);
    }
  });

  it("asks to complete a confirmed one only once its time is gone", () => {
    const [ahead, gone] = [AHEAD, GONE].map((time) =>
      make("a", "confirmed", time),
    ) as [ReturnType<typeof make>, ReturnType<typeof make>];
    expect(primaryAction(gone, NOW)).toBe("complete");
    expect(primaryAction(ahead, NOW)).toBeUndefined();
    expect(overflowActions(ahead, NOW)).toContain("complete");
  });

  it("folds every other allowed action into the overflow menu", () => {
    for (const appointment of all) {
      const primary = primaryAction(appointment, NOW);
      const overflow = overflowActions(appointment, NOW);
      expect(overflow).not.toContain(primary);
      expect([...overflow, ...(primary ? [primary] : [])].sort()).toEqual(
        Object.entries(allowedActions(appointment.status))
          .filter(([, ok]) => ok)
          .map(([action]) => action)
          .sort(),
      );
    }
  });
});
