import { expect, it } from "vitest";

import { rawKeyPattern } from "../../../../e2e/helpers/translations";
import { IDENTITY_SIGNING_GUIDE } from "./identity";

// The guide is shown on Deploy, where the launch journey fails on any text
// that looks like an untranslated key (`user.id` matches the `user` group).
it("shows no text that reads as an untranslated key", () => {
  expect(IDENTITY_SIGNING_GUIDE).not.toMatch(rawKeyPattern());
});
