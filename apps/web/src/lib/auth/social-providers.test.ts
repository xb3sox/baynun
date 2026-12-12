import { describe, expect, it } from "vitest";

import { SocialProvider } from "@workspace/auth";

import { getConfiguredSocialProviders } from "./social-providers";

const ALL = [
  SocialProvider.APPLE,
  SocialProvider.GOOGLE,
  SocialProvider.GITHUB,
] as const;

describe("getConfiguredSocialProviders", () => {
  it("hides every provider when none is configured", () => {
    expect(getConfiguredSocialProviders(ALL, {})).toEqual([]);
  });

  it("keeps a provider only when both its id and secret are set", () => {
    expect(
      getConfiguredSocialProviders(ALL, {
        GOOGLE_CLIENT_ID: "id",
        GOOGLE_CLIENT_SECRET: "secret",
        GITHUB_CLIENT_ID: "id",
      }),
    ).toEqual([SocialProvider.GOOGLE]);
  });

  it("treats blank and placeholder values as unset", () => {
    expect(
      getConfiguredSocialProviders(ALL, {
        APPLE_CLIENT_ID: "  ",
        APPLE_CLIENT_SECRET: "secret",
        GITHUB_CLIENT_ID: "<your-github-client-id>",
        GITHUB_CLIENT_SECRET: "<your-github-client-secret>",
      }),
    ).toEqual([]);
  });

  it("keeps the configured order", () => {
    const env = {
      APPLE_CLIENT_ID: "a",
      APPLE_CLIENT_SECRET: "a",
      GITHUB_CLIENT_ID: "g",
      GITHUB_CLIENT_SECRET: "g",
    };
    expect(getConfiguredSocialProviders(ALL, env)).toEqual([
      SocialProvider.APPLE,
      SocialProvider.GITHUB,
    ]);
  });
});
