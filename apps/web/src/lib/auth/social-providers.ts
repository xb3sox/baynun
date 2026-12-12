import { SocialProvider } from "@workspace/auth";

/** The server env pair each provider needs (packages/auth/src/env.ts). */
const CREDENTIALS = {
  [SocialProvider.APPLE]: ["APPLE_CLIENT_ID", "APPLE_CLIENT_SECRET"],
  [SocialProvider.GOOGLE]: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  [SocialProvider.GITHUB]: ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
} as const satisfies Record<SocialProvider, readonly [keyof Env, keyof Env]>;

/** Only the credential keys of the server env are read. */
interface Env {
  readonly APPLE_CLIENT_ID?: string;
  readonly APPLE_CLIENT_SECRET?: string;
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly GITHUB_CLIENT_ID?: string;
  readonly GITHUB_CLIENT_SECRET?: string;
}

/** Blank and `<placeholder>` values (as in .env.example) count as unset. */
const isSet = (value: string | undefined): boolean =>
  !!value?.trim() && !value.trim().startsWith("<");

/**
 * The social providers with both a client id and secret, in the given order.
 * A sign-in button for any other provider would only lead to an error page.
 * Server-only: it reads server env.
 */
export const getConfiguredSocialProviders = (
  providers: readonly SocialProvider[],
  env: Env,
): SocialProvider[] =>
  providers.filter((provider) =>
    CREDENTIALS[provider].every((key) => isSet(env[key])),
  );
