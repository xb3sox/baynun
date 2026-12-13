import { describe, expect, it } from "vitest";

import {
  canSaveEventDraft,
  EMPTY_EVENT_DRAFT,
  eventDraftFrom,
  eventSendStateKey,
  eventSkipReasonKey,
  isEventDraftChanged,
  pickEventTemplate,
  setEventVariable,
  storeEventsWarningKey,
} from "./events";

const saved = {
  event: "order_created",
  templateId: "tpl_1",
  variables: ["customer_name", "order_number"],
  enabled: true,
};

describe("event template drafts", () => {
  it("starts empty, or from the saved mapping", () => {
    expect(eventDraftFrom(undefined)).toEqual(EMPTY_EVENT_DRAFT);
    expect(eventDraftFrom(saved)).toEqual({
      templateId: "tpl_1",
      variables: ["customer_name", "order_number"],
    });
  });

  it("prefills one value per template variable in the event's order", () => {
    expect(pickEventTemplate("order_fulfilled", "tpl_2", 3)).toEqual({
      templateId: "tpl_2",
      variables: ["customer_name", "order_number", "tracking_number"],
    });
    expect(pickEventTemplate("appointment_booked", "tpl_3", 0)).toEqual({
      templateId: "tpl_3",
      variables: [],
    });
    // More variables than the event has values: the rest stay unchosen.
    expect(
      pickEventTemplate("appointment_booked", "tpl_4", 5).variables,
    ).toEqual(["customer_name", "service", "time", "zone", ""]);
  });

  it("saves only a complete draft of values the event has", () => {
    const draft = pickEventTemplate("order_created", "tpl_1", 2);
    expect(canSaveEventDraft("order_created", draft, 2)).toBe(true);
    expect(canSaveEventDraft("order_created", draft, 3)).toBe(false);
    expect(canSaveEventDraft("order_created", draft, undefined)).toBe(false);
    expect(
      canSaveEventDraft(
        "order_created",
        setEventVariable(draft, 1, "tracking_url"),
        2,
      ),
    ).toBe(false);
    expect(canSaveEventDraft("order_created", EMPTY_EVENT_DRAFT, 0)).toBe(
      false,
    );
  });

  it("tracks unsaved changes", () => {
    expect(isEventDraftChanged(EMPTY_EVENT_DRAFT, undefined)).toBe(false);
    expect(isEventDraftChanged(eventDraftFrom(saved), saved)).toBe(false);
    expect(
      isEventDraftChanged(
        setEventVariable(eventDraftFrom(saved), 0, "order_total"),
        saved,
      ),
    ).toBe(true);
  });
});

describe("send log state", () => {
  it("shows skipped events, then the message's delivery", () => {
    expect(eventSendStateKey({ status: "skipped", deliveryStatus: null })).toBe(
      "skipped",
    );
    expect(
      eventSendStateKey({ status: "queued", deliveryStatus: "pending" }),
    ).toBe("queued");
    expect(
      eventSendStateKey({ status: "queued", deliveryStatus: "sent" }),
    ).toBe("sent");
    expect(
      eventSendStateKey({ status: "queued", deliveryStatus: "read" }),
    ).toBe("delivered");
    expect(
      eventSendStateKey({ status: "queued", deliveryStatus: "failed" }),
    ).toBe("failed");
    // The message was deleted since: still counted as queued.
    expect(eventSendStateKey({ status: "queued", deliveryStatus: null })).toBe(
      "queued",
    );
  });
});

describe("skip reasons", () => {
  it("maps known reasons and falls back for unknown ones", () => {
    expect(eventSkipReasonKey("opted_out")).toBe("opted_out");
    expect(eventSkipReasonKey("something_new")).toBe("unknown");
    expect(eventSkipReasonKey(null)).toBe("unknown");
  });
});

describe("store events warning", () => {
  it("warns when no store is connected or the store refused the topic", () => {
    expect(storeEventsWarningKey("not_connected")).toBe("storeNotConnected");
    expect(storeEventsWarningKey("failed")).toBe("storeRefused");
    expect(storeEventsWarningKey("subscribed")).toBeNull();
    expect(storeEventsWarningKey(null)).toBeNull();
  });
});
