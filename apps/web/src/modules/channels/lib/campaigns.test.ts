import { describe, expect, it } from "vitest";

import {
  buildCampaignBody,
  campaignErrorKey,
  campaignReasonKey,
  canCancelCampaign,
  EMPTY_CAMPAIGN_DRAFT,
  MESSAGING_LIMIT_OPTIONS,
  messagingLimitFromOption,
  messagingLimitOption,
  validateCampaignDraft,
} from "./campaigns";

const draft = {
  ...EMPTY_CAMPAIGN_DRAFT,
  name: " Spring offer ",
  connectionId: "conn-1",
  templateId: "tpl-1",
  segmentId: "seg-1",
  parameters: [" Noura ", "20%"],
};
const NOW = new Date("2026-12-09T10:00:00.000Z");

describe("messaging limit options (issue #531)", () => {
  it("round-trips Meta's tiers and unlimited", () => {
    expect(MESSAGING_LIMIT_OPTIONS).toEqual([
      "250",
      "2000",
      "10000",
      "100000",
      "unlimited",
    ]);
    for (const option of MESSAGING_LIMIT_OPTIONS) {
      expect(messagingLimitOption(messagingLimitFromOption(option))).toBe(
        option,
      );
    }
    expect(messagingLimitFromOption("unlimited")).toBeNull();
    expect(messagingLimitFromOption("2000")).toBe(2000);
  });
});

describe("campaign draft", () => {
  it("needs a name, number, template, segment and every template value", () => {
    expect(validateCampaignDraft(EMPTY_CAMPAIGN_DRAFT, 0, NOW)).toEqual({
      name: "required",
      connectionId: "required",
      templateId: "required",
      segmentId: "required",
    });
    expect(
      validateCampaignDraft({ ...draft, parameters: ["Noura", " "] }, 2, NOW),
    ).toEqual({ parameters: "required" });
    expect(validateCampaignDraft(draft, 2, NOW)).toEqual({});
  });

  it("needs a future send time when scheduled", () => {
    const later = { ...draft, sendNow: false };
    expect(validateCampaignDraft(later, 2, NOW)).toEqual({
      scheduledAt: "required",
    });
    expect(
      validateCampaignDraft(
        { ...later, scheduledAt: "2026-12-09T09:00:00.000Z" },
        2,
        NOW,
      ),
    ).toEqual({ scheduledAt: "past" });
    expect(
      validateCampaignDraft(
        { ...later, scheduledAt: "2026-12-10T09:00:00.000Z" },
        2,
        NOW,
      ),
    ).toEqual({});
  });

  it("builds the API body: trimmed values, send time only when scheduled", () => {
    expect(buildCampaignBody(draft, 2)).toEqual({
      name: "Spring offer",
      connectionId: "conn-1",
      templateId: "tpl-1",
      segmentId: "seg-1",
      parameters: ["Noura", "20%"],
    });
    expect(
      buildCampaignBody(
        {
          ...draft,
          sendNow: false,
          scheduledAt: "2026-12-10T09:00:00.000Z",
          parameters: ["Noura", "20%", "stale"],
        },
        2,
      ),
    ).toMatchObject({
      parameters: ["Noura", "20%"],
      scheduledAt: "2026-12-10T09:00:00.000Z",
    });
  });
});

describe("campaign states", () => {
  it("cancels only scheduled or running campaigns", () => {
    expect(canCancelCampaign("scheduled")).toBe(true);
    expect(canCancelCampaign("running")).toBe(true);
    expect(canCancelCampaign("completed")).toBe(false);
    expect(canCancelCampaign("cancelled")).toBe(false);
    expect(canCancelCampaign("failed")).toBe(false);
  });

  it("explains why a campaign waits or stopped", () => {
    expect(campaignReasonKey("messaging_limit")).toBe("messagingLimit");
    expect(campaignReasonKey("template_unavailable")).toBe(
      "templateUnavailable",
    );
    expect(campaignReasonKey("connection_disabled")).toBe("connectionDisabled");
    expect(campaignReasonKey("segment_deleted")).toBe("segmentDeleted");
    expect(campaignReasonKey("something_new")).toBe("other");
    expect(campaignReasonKey(null)).toBeNull();
  });

  it("maps the API's campaign errors", () => {
    expect(campaignErrorKey({ code: "whatsapp.campaign_time_past" })).toBe(
      "timePast",
    );
    expect(campaignErrorKey({ code: "whatsapp.campaign_time_too_far" })).toBe(
      "timeTooFar",
    );
    expect(campaignErrorKey({ code: "whatsapp.template_not_approved" })).toBe(
      "templateNotApproved",
    );
    expect(campaignErrorKey({ code: "whatsapp.template_parameters" })).toBe(
      "templateParameters",
    );
    expect(campaignErrorKey({ code: "whatsapp.connection_disabled" })).toBe(
      "connectionDisabled",
    );
    expect(
      campaignErrorKey({ code: "whatsapp.campaign_not_cancellable" }),
    ).toBe("notCancellable");
    expect(campaignErrorKey({ status: 404 })).toBeNull();
  });
});
