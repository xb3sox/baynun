/** Pages of a workspace by the first part of their address. */
const SECTIONS = {
  inbox: "inbox",
  contacts: "contacts",
  leads: "leads",
  appointments: "appointments",
  missions: "agents",
  agents: "agents",
  analytics: "analytics",
  settings: "settingsPage",
} as const;

const isSection = (value: string): value is keyof typeof SECTIONS =>
  Object.hasOwn(SECTIONS, value);

export type PageShape =
  | (typeof SECTIONS)[keyof typeof SECTIONS]
  | "home"
  | "workspaces"
  | "record"
  | "agent"
  | "form"
  | "teamPerformance"
  | "list";

/**
 * Which page the address names. A parent's loading state shows first on the
 * way into a page below it, so it has to draw that page, not its own.
 */
export function pageShape(pathname: string | null): PageShape {
  const parts = (pathname ?? "").split("/").filter(Boolean);
  if (parts.includes("admin") && !parts.includes("dashboard")) return "list";
  const start = parts.indexOf("dashboard");
  if (start < 0) return "home";
  const [workspace, section, record] = parts.slice(start + 1);
  if (!workspace) return "workspaces";
  // "settings" is reserved: no workspace has it as its address.
  if (workspace === "settings") return "settingsPage";
  if (!section || !isSection(section)) return "home";
  if (section === "analytics" && record === "team") return "teamPerformance";
  if (record === "new") return "form";
  if (record && section === "agents") return "agent";
  if (record && (section === "contacts" || section === "missions")) {
    return "record";
  }
  return SECTIONS[section];
}
