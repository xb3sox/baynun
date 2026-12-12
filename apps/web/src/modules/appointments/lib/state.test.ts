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
  overflowActions,
  primaryAction,
} from "./state";

import type { AppointmentStatus } from "./state";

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
    expect(appointmentStatusTone("requested")).toBe("info");
    expect(appointmentStatusTone("confirmed")).toBe("success");
    expect(appointmentStatusTone("rejected")).toBe("danger");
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

describe("groupAppointments", () => {
  it("sorts upcoming soonest-first and gives requests with no time their own group", () => {
    const groups = groupAppointments(
      [
        make("late", "requested", "2026-12-20T10:00:00Z"),
        make("none-new", "requested", null, {
          createdAt: "2026-12-05T00:00:00Z",
        }),
        make("soon", "confirmed", "2026-12-11T10:00:00Z"),
        make("none-old", "requested", null, {
          createdAt: "2026-12-02T00:00:00Z",
        }),
      ],
      NOW,
    );
    expect(groups.map((g) => g.id)).toEqual(["upcoming", "noTime"]);
    expect(groups[0]?.items.map((a) => a.id)).toEqual(["soon", "late"]);
    expect(groups[1]?.items.map((a) => a.id)).toEqual(["none-old", "none-new"]);
  });

  it("moves past and closed requests to earlier, most recent first", () => {
    const groups = groupAppointments(
      [
        make("past", "requested", "2026-12-01T10:00:00Z"),
        make("cancelled-future", "cancelled", "2026-12-30T10:00:00Z"),
        make("done", "completed", "2026-12-09T10:00:00Z"),
        make("rejected-none", "rejected", null),
      ],
      NOW,
    );
    expect(groups.map((g) => g.id)).toEqual(["earlier"]);
    expect(groups[0]?.items.map((a) => a.id)).toEqual([
      "cancelled-future",
      "done",
      "past",
      "rejected-none",
    ]);
  });

  it("uses the confirmed time over the requested one", () => {
    const groups = groupAppointments(
      [
        make("moved", "rescheduled", "2026-12-01T10:00:00Z", {
          confirmedAt: "2026-12-15T10:00:00Z",
        }),
      ],
      NOW,
    );
    expect(groups.map((g) => g.id)).toEqual(["upcoming"]);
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

  it("never confirms an AI-read time in one click", () => {
    expect(canConfirmDirectly(ai)).toBe(false);
    expect(canConfirmDirectly({ ...ai, requestedAt: null })).toBe(false);
    expect(
      canConfirmDirectly({
        ...ai,
        status: "rescheduled",
        confirmedAt: "2026-12-02T15:00:00Z",
      }),
    ).toBe(true);
  });
});

describe("primaryAction / overflowActions (#289 compact rows)", () => {
  it("offers one forward move per open status, and only when allowed", () => {
    expect(primaryAction("requested")).toBe("confirm");
    expect(primaryAction("rescheduled")).toBe("confirm");
    expect(primaryAction("confirmed")).toBe("complete");
    for (const status of ["rejected", "cancelled", "completed"] as const) {
      expect(primaryAction(status)).toBeUndefined();
    }
    for (const status of APPOINTMENT_STATUSES) {
      const primary = primaryAction(status);
      if (primary) expect(allowedActions(status)[primary]).toBe(true);
    }
  });

  it("folds every other allowed action into the overflow menu", () => {
    for (const status of APPOINTMENT_STATUSES) {
      const allowed = allowedActions(status);
      const primary = primaryAction(status);
      const overflow = overflowActions(status);
      expect(overflow).not.toContain(primary);
      const all = [...overflow, ...(primary ? [primary] : [])].sort();
      expect(all).toEqual(
        Object.entries(allowed)
          .filter(([, ok]) => ok)
          .map(([action]) => action)
          .sort(),
      );
    }
  });
});
