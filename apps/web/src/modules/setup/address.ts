import { pathsConfig } from "~/config/paths";

/** What the address of an open set-up carries. */
const KEPT = ["step", "agent", "lang", "site"] as const;

/** The set-up of a workspace, at the step an address asked for. */
export function setupAddress(
  slug: string,
  query: Readonly<Record<string, string | string[] | undefined>>,
): string {
  const kept = new URLSearchParams();
  for (const key of KEPT) {
    const value = query[key];
    if (typeof value === "string") kept.set(key, value);
  }
  const target = pathsConfig.setup.organization(slug);
  return kept.size > 0 ? `${target}?${kept.toString()}` : target;
}
