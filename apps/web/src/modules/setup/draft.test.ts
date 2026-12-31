// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearDraft, readDraft, saveDraft, templateOf } from "./draft";

const KEY = "baynun:setup:u1";

afterEach(() => {
  clearDraft("u1");
  vi.restoreAllMocks();
});

describe("setup draft", () => {
  it("starts with nothing answered: no website is not the same as unasked", () => {
    const draft = readDraft("u1");
    expect(draft.site).toBeUndefined();
    expect(draft.businessName).toBeUndefined();
    expect(draft.template).toBeUndefined();
  });

  it("starts from the agent for any business until a kind is chosen", () => {
    expect(templateOf(undefined).id).toBe("general");
    expect(templateOf("restaurant").id).toBe("restaurant");
  });

  it("keeps the answers of each person apart, in this tab only", () => {
    saveDraft("u1", { address: "acme.sa", site: "https://acme.sa/" });
    saveDraft("u1", { tone: "formal" });
    expect(readDraft("u1")).toMatchObject({
      address: "acme.sa",
      site: "https://acme.sa/",
      tone: "formal",
    });
    expect(readDraft("u2").site).toBeUndefined();
    expect(sessionStorage.getItem(KEY)).toContain("acme.sa");
    clearDraft("u1");
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(readDraft("u1").address).toBe("");
  });

  it("ignores a stored value it does not understand", () => {
    sessionStorage.setItem(KEY, '{"tone":"rude"}');
    expect(readDraft("u1").tone).toBe("friendly");
  });

  it("still works while the page is open when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    saveDraft("u1", { businessName: "Acme" });
    expect(readDraft("u1").businessName).toBe("Acme");
  });
});
