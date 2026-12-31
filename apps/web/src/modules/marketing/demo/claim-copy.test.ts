import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as z from "zod";

import { claimDescriptionKey } from "./claim-copy";

const Messages = z.object({
  demo: z.object({ claim: z.record(z.string(), z.string()) }),
});

const claimStrings = (locale: "ar" | "en") =>
  Messages.parse(
    JSON.parse(
      readFileSync(
        new URL(
          `../../../../../../packages/i18n/src/translations/${locale}/marketing.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  ).demo.claim;

describe("demo claim text (#1161)", () => {
  it("says sign-up is by invitation only while it is", () => {
    expect(claimDescriptionKey(true)).toBe("demo.claim.descriptionInviteOnly");
    expect(claimDescriptionKey(false)).toBe("demo.claim.description");
    expect(claimStrings("en").descriptionInviteOnly).toContain("by invitation");
    expect(claimStrings("en").descriptionInviteOnly).not.toContain(
      "free account",
    );
    expect(claimStrings("ar").descriptionInviteOnly).toContain("بدعوة");
  });
});
