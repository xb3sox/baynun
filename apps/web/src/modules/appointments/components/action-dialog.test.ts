// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { dialogReturnFocus } from "./action-dialog";

// The dialog module reaches the API client, which reads the app env.
vi.mock("~/lib/api/client", () => ({ api: {} }));

function row(id: string, keys: string[]): HTMLElement {
  const article = document.createElement("article");
  article.dataset.appointmentId = id;
  for (const key of keys) {
    const button = document.createElement("button");
    button.dataset.focusKey = key;
    article.append(button);
  }
  return article;
}

describe("dialogReturnFocus (#289 review)", () => {
  it("returns to the row's own control for the action (the primary button)", () => {
    const root = document.createElement("div");
    root.append(row("a1", ["confirm", "details", "overflow"]));
    const target = dialogReturnFocus("a1", "confirm", root);
    expect(target).not.toBe(true);
    expect((target as HTMLElement).dataset.focusKey).toBe("confirm");
  });

  it("returns to the overflow button for actions opened from the menu", () => {
    const root = document.createElement("div");
    root.append(row("other", ["overflow"]), row("a1", ["confirm", "overflow"]));
    for (const action of ["reschedule", "reject", "cancel"] as const) {
      const target = dialogReturnFocus("a1", action, root) as HTMLElement;
      expect(target.dataset.focusKey).toBe("overflow");
      expect(target.closest("article")?.dataset.appointmentId).toBe("a1");
    }
  });

  it("knows the shared row menu by the menu it opens", () => {
    const root = document.createElement("div");
    const line = row("a1", ["confirm"]);
    const menu = document.createElement("button");
    menu.setAttribute("aria-haspopup", "menu");
    line.append(menu);
    root.append(line);
    expect(dialogReturnFocus("a1", "cancel", root)).toBe(menu);
  });

  it("returns to the open sheet, not to the row behind it", () => {
    const root = document.createElement("div");
    const sheet = row("a1", ["confirm"]);
    root.append(row("a1", ["confirm"]), sheet);
    expect(dialogReturnFocus("a1", "confirm", root)).toBe(sheet.firstChild);
  });

  it("falls back to the row's link when it has no such control", () => {
    const root = document.createElement("div");
    const line = row("a1", []);
    const link = document.createElement("a");
    line.append(link);
    root.append(line);
    expect(dialogReturnFocus("a1", "cancel", root)).toBe(link);
  });

  it("falls back to the row, then to the default when the row is gone", () => {
    const root = document.createElement("div");
    const bare = row("a1", []);
    root.append(bare);
    expect(dialogReturnFocus("a1", "cancel", root)).toBe(bare);
    expect(dialogReturnFocus("missing", "cancel", root)).toBe(true);
  });
});
