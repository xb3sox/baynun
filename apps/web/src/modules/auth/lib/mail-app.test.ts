import { describe, expect, it } from "vitest";

import { mailAppFor } from "./mail-app";

describe("mailAppFor", () => {
  it("knows the mailbox from the address, however it was typed", () => {
    expect(mailAppFor("sara@gmail.com")?.name).toBe("Gmail");
    expect(mailAppFor(" Sara@Hotmail.COM ")?.name).toBe("Outlook");
    expect(mailAppFor("sara@yahoo.com")?.name).toBe("Yahoo Mail");
    expect(mailAppFor("sara@me.com")?.name).toBe("iCloud Mail");
  });

  it("does not guess for a company's own address", () => {
    expect(mailAppFor("sara@rosecorner.sa")).toBeUndefined();
    expect(mailAppFor("sara@gmail.com.example.net")).toBeUndefined();
    expect(mailAppFor("")).toBeUndefined();
  });

  it("keeps the address out of the link", () => {
    for (const host of [
      "gmail.com",
      "outlook.com",
      "yahoo.com",
      "icloud.com",
    ]) {
      const { href } = mailAppFor(`sara@${host}`)!;
      expect(href).toMatch(/^https:\/\//);
      expect(href).not.toContain("sara");
      expect(new URL(href).search).toBe("");
    }
  });
});
