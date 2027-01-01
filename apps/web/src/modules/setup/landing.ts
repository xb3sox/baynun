import { pathsConfig } from "~/config/paths";

export interface LandingFacts {
  /** `null` when signed out. */
  readonly user: {
    readonly isGuest: boolean;
    readonly isEmailVerified: boolean;
    /** Baynun's own people, who may have no workspace at all. */
    readonly isPlatformStaff: boolean;
  } | null;
  /** Support staff signed in as this person. */
  readonly isImpersonated: boolean;
  /** `null` when the list could not be loaded. */
  readonly workspaces: readonly { readonly slug: string }[] | null;
  /**
   * A pending invitation that has not expired; `null` when that could not be
   * loaded. The server only tells people with a confirmed email.
   */
  readonly hasInvitation: boolean | null;
  /** About the only workspace; `null` when unknown or when there are more. */
  readonly onlyWorkspace: {
    readonly hasAgent: boolean;
    readonly mayCreateAgent: boolean;
  } | null;
}

export type Landing =
  | { readonly screen: "start" | "guest" | "verify" }
  | { readonly redirectTo: string };

const SIGN_IN = `${pathsConfig.auth.login}?redirectTo=${encodeURIComponent(pathsConfig.setup.index)}`;
const WORKSPACES: Landing = { redirectTo: pathsConfig.dashboard.user.index };

/**
 * Where a person belongs after signing in: in their workspace, choosing one,
 * or making their first agent. When something is unknown it never blocks them:
 * the workspace list always works.
 */
export function landing(facts: LandingFacts): Landing {
  const { user, workspaces } = facts;
  if (!user) return { redirectTo: SIGN_IN };
  if (user.isGuest) return { screen: "guest" };
  if (facts.isImpersonated || !workspaces || facts.hasInvitation) {
    return WORKSPACES;
  }

  const [first, ...others] = workspaces;
  if (!first) {
    if (user.isPlatformStaff) return WORKSPACES;
    if (!user.isEmailVerified) return { screen: "verify" };
    return facts.hasInvitation === null ? WORKSPACES : { screen: "start" };
  }
  if (others.length > 0) return WORKSPACES;

  const needsAgent =
    facts.onlyWorkspace?.hasAgent === false &&
    facts.onlyWorkspace.mayCreateAgent;
  if (!needsAgent) {
    return { redirectTo: pathsConfig.dashboard.organization(first.slug).index };
  }
  return user.isEmailVerified
    ? { redirectTo: pathsConfig.setup.organization(first.slug) }
    : { screen: "verify" };
}

/** An empty workspace list says nothing: those people start at setup. */
export function belongsInSetup(facts: LandingFacts): boolean {
  if (facts.workspaces?.length !== 0) return false;
  const target = landing(facts);
  return "screen" in target && target.screen !== "guest";
}
