import { describe, expect, it } from "vitest";

import {
  buildMissionBody,
  canCancelMission,
  EMPTY_MISSION_DRAFT,
  errorsOfStep,
  failedStep,
  firstErrorField,
  MISSION_STEPS,
  missionErrorKey,
  missionReasonKey,
  stepAfter,
  validateMissionDraft,
} from "./missions";

import type { MissionDraft } from "./missions";

const draft: MissionDraft = {
  ...EMPTY_MISSION_DRAFT,
  name: " Renewal follow-up ",
  goal: " The customer books a renewal call ",
  connectionId: "conn-1",
  templateId: "tpl-1",
  segmentId: "seg-1",
  parameters: [" Noura ", "20%", "stale"],
};

describe("validateMissionDraft", () => {
  it("asks for every required field", () => {
    expect(validateMissionDraft(EMPTY_MISSION_DRAFT, 1)).toEqual({
      name: "required",
      goal: "required",
      connectionId: "required",
      templateId: "required",
      segmentId: "required",
      parameters: "required",
    });
  });

  it("accepts a complete draft with the API's defaults", () => {
    expect(validateMissionDraft(draft, 2)).toEqual({});
  });

  it("asks for the bot or Page and the first message on other channels", () => {
    for (const channel of ["telegram", "messenger", "instagram"] as const) {
      expect(
        validateMissionDraft({ ...draft, channel, connectionId: "" }, 2),
      ).toEqual({ channelId: "required", message: "required" });
      expect(
        validateMissionDraft(
          { ...draft, channel, channelId: "bot-1", message: " Hi " },
          0,
        ),
      ).toEqual({});
    }
  });

  it("checks the goal length, the limits, quiet hours and the time zone", () => {
    expect(
      validateMissionDraft(
        {
          ...draft,
          goal: "ok",
          maxAttempts: "11",
          followUpAfterHours: "0",
          quietStart: "24",
          quietEnd: "x",
          timezone: "Mars/Olympus",
        },
        2,
      ),
    ).toEqual({
      goal: "tooShort",
      maxAttempts: "range",
      followUpAfterHours: "range",
      quietHours: "range",
      timezone: "invalid",
    });
  });
});

describe("buildMissionBody", () => {
  it("trims the text and sends numbers and as many values as the template has", () => {
    expect(
      buildMissionBody(
        {
          ...draft,
          maxAttempts: "4",
          followUpAfterHours: "24",
          approval: "all",
        },
        2,
      ),
    ).toEqual({
      name: "Renewal follow-up",
      goal: "The customer books a renewal call",
      channel: "whatsapp",
      connectionId: "conn-1",
      templateId: "tpl-1",
      segmentId: "seg-1",
      parameters: ["Noura", "20%"],
      maxAttempts: 4,
      followUpAfterHours: 24,
      approval: "all",
      quietHours: { start: 21, end: 9 },
      timezone: "Asia/Riyadh",
    });
  });

  it("sends the bot or Page and the first message, no template, elsewhere", () => {
    expect(
      buildMissionBody(
        {
          ...draft,
          channel: "telegram",
          channelId: "bot-1",
          message: " Hello! ",
        },
        2,
      ),
    ).toEqual({
      name: "Renewal follow-up",
      goal: "The customer books a renewal call",
      channel: "telegram",
      channelId: "bot-1",
      message: "Hello!",
      segmentId: "seg-1",
      maxAttempts: 3,
      followUpAfterHours: 48,
      approval: "ai_drafts",
      quietHours: { start: 21, end: 9 },
      timezone: "Asia/Riyadh",
    });
  });
});

describe("mission states and errors", () => {
  it("cancels only running missions", () => {
    expect(canCancelMission("running")).toBe(true);
    expect(canCancelMission("completed")).toBe(false);
    expect(canCancelMission("cancelled")).toBe(false);
    expect(canCancelMission("failed")).toBe(false);
  });

  it("says why a mission stopped, in the words of its channel", () => {
    expect(missionReasonKey(null)).toBeNull();
    expect(missionReasonKey("segment_deleted")).toBe("segmentDeleted");
    expect(missionReasonKey("something_new")).toBe("other");
    // The API has one code for a number, a bot and a Page.
    expect(missionReasonKey("connection_disabled")).toBe("connectionDisabled");
    expect(missionReasonKey("connection_disabled", "telegram")).toBe(
      "channelDisabled",
    );
  });

  it("maps the API codes to mission messages", () => {
    expect(
      missionErrorKey({ status: 409, code: "mission.not_cancellable" }),
    ).toBe("notCancellable");
    expect(
      missionErrorKey({ status: 409, code: "mission.no_pending_draft" }),
    ).toBe("noPendingDraft");
    expect(
      missionErrorKey({ status: 409, code: "whatsapp.template_not_approved" }),
    ).toBe("templateNotApproved");
    expect(
      missionErrorKey({ status: 422, code: "whatsapp.template_parameters" }),
    ).toBe("templateParameters");
    expect(
      missionErrorKey({ status: 409, code: "whatsapp.connection_disabled" }),
    ).toBe("connectionDisabled");
    expect(
      missionErrorKey({ status: 409, code: "mission.channel_disabled" }),
    ).toBe("channelDisabled");
    expect(
      missionErrorKey({ status: 409, code: "mission.ai_unavailable" }),
    ).toBe("aiUnavailable");
    // A number, template or segment gone between loading the form and saving.
    expect(
      missionErrorKey({ status: 404, code: "error.not_found" }, "create"),
    ).toBe("createNotFound");
    // Cancel, approve or reject: the mission or the contact is gone.
    expect(missionErrorKey({ status: 404, code: "error.not_found" })).toBe(
      "notFound",
    );
    expect(
      missionErrorKey({ status: 404, code: "error.not_found" }, "action"),
    ).toBe("notFound");
    expect(
      missionErrorKey({ status: 403, code: "error.forbidden" }),
    ).toBeNull();
    expect(missionErrorKey({})).toBeNull();
  });
});

const asked = (errors: ReturnType<typeof validateMissionDraft>) =>
  MISSION_STEPS.flatMap((step) =>
    Object.keys(errorsOfStep(errors, step)),
  ).sort();

describe("the steps of a new mission", () => {
  const empty = validateMissionDraft(EMPTY_MISSION_DRAFT, 1);

  it("asks for every field in exactly one step", () => {
    const all = validateMissionDraft(
      {
        ...EMPTY_MISSION_DRAFT,
        maxAttempts: "",
        followUpAfterHours: "",
        quietStart: "",
        timezone: "",
      },
      1,
    );
    const other = validateMissionDraft(
      { ...EMPTY_MISSION_DRAFT, channel: "telegram" },
      0,
    );
    expect(asked(all)).toEqual(Object.keys(all).sort());
    expect(asked(other)).toEqual(Object.keys(other).sort());
  });

  it("checks one step at a time, first field first", () => {
    expect(errorsOfStep(empty, "goal")).toEqual({
      goal: "required",
      name: "required",
    });
    expect(firstErrorField(empty, "goal")).toBe("goal");
    expect(firstErrorField(empty, "message")).toBe("connectionId");
    expect(firstErrorField(empty, "review")).toBeUndefined();
  });

  it("leads from one step to the next the first time", () => {
    expect(stepAfter("goal", "goal", empty)).toBe("who");
    expect(stepAfter("message", "message", {})).toBe("followUps");
    expect(stepAfter("followUps", "followUps", {})).toBe("review");
  });

  it("goes back to where they were after a change, by way of what it broke", () => {
    expect(stepAfter("goal", "review", {})).toBe("review");
    expect(stepAfter("who", "review", { templateId: "required" })).toBe(
      "message",
    );
    // A step not seen yet is not an error to go back for.
    expect(stepAfter("goal", "message", { maxAttempts: "range" })).toBe(
      "message",
    );
  });

  it("opens the step that can put a refused start right", () => {
    expect(failedStep("templateNotApproved")).toBe("message");
    expect(failedStep("channelDisabled")).toBe("message");
    expect(failedStep("aiUnavailable")).toBe("review");
    expect(failedStep(null)).toBe("review");
  });
});
