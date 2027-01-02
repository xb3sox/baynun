import { pathsConfig } from "~/config/paths";

import type { NavBadge } from "../sidebar/types";
import type { MemberRole } from "@workspace/auth";
import type { Icons } from "@workspace/ui-web/icons";

/**
 * The organization dashboard's navigation, in one place. Each entry names the
 * lowest workspace role that can use the page (mirroring what the API allows:
 * channels are admin and above, everything else any member), and the shell,
 * the sidebar, the command palette and the settings sub-nav all build from it
 * on the server, so an item that would lead to a 403 never renders.
 */

export type NavId =
  | "home"
  | "analytics"
  | "inbox"
  | "agents"
  | "customers"
  | "contacts"
  | "leads"
  | "appointments"
  | "missions"
  | "channels"
  | "integrations"
  | "automation"
  | "settings"
  | "general"
  | "members"
  | "billing"
  | "privacy"
  | "audit";

type OrganizationPaths = ReturnType<typeof pathsConfig.dashboard.organization>;

export interface NavEntry {
  readonly id: NavId;
  /** Key in the `common` namespace. */
  readonly label: string;
  readonly icon: keyof typeof Icons;
  /** Lowest role that sees the entry (and the API lets use it). */
  readonly minRole: MemberRole;
  readonly href: (paths: OrganizationPaths) => string;
  /** Active only on this exact path; nested routes keep the item active when false. */
  readonly exact?: boolean;
  /** Live count after the label (rendered client-side, seeded on the server). */
  readonly badge?: NavBadge;
  readonly children?: readonly NavEntry[];
  /**
   * The children are reached through the page's own sub-nav, so the sidebar
   * shows one link (active on every child) instead of drilling in.
   */
  readonly subNav?: boolean;
}

const ROLE_RANK: Record<MemberRole, number> = {
  member: 0,
  admin: 1,
  owner: 2,
};

export const NAV: readonly NavEntry[] = [
  {
    id: "home",
    label: "home",
    icon: "Home",
    minRole: "member",
    href: (p) => p.index,
  },
  {
    id: "inbox",
    label: "inbox",
    icon: "Inbox",
    minRole: "member",
    href: (p) => p.inbox.index,
    exact: false,
    badge: "inbox",
  },
  {
    id: "customers",
    label: "customers",
    icon: "UserRound",
    minRole: "member",
    href: (p) => p.contacts.index,
    children: [
      {
        id: "contacts",
        label: "contacts",
        // One person: the group of people is the team.
        icon: "UserRound",
        minRole: "member",
        href: (p) => p.contacts.index,
        exact: false,
      },
      {
        id: "leads",
        label: "leads",
        icon: "UserRoundPlus",
        minRole: "member",
        href: (p) => p.leads,
      },
      {
        id: "appointments",
        label: "appointments",
        icon: "Calendar",
        minRole: "member",
        href: (p) => p.appointments,
      },
      {
        id: "missions",
        label: "missions",
        icon: "Send",
        // Missions message customers for the workspace: admins only
        // (missions router `adminOnly`).
        minRole: "admin",
        // One mission has its own page.
        exact: false,
        href: (p) => p.missions,
      },
    ],
  },
  {
    id: "agents",
    label: "agents",
    icon: "MessagesSquare",
    minRole: "member",
    href: (p) => p.agents.index,
    exact: false,
  },
  {
    id: "analytics",
    label: "analytics",
    icon: "TrendingUp",
    minRole: "member",
    href: (p) => p.analytics,
    // Team performance (/analytics/team) keeps Analytics active.
    exact: false,
  },
  {
    id: "settings",
    label: "settings",
    icon: "Settings",
    minRole: "member",
    href: (p) => p.settings.index,
    exact: false,
    subNav: true,
    children: [
      {
        id: "general",
        label: "workspace",
        icon: "Settings",
        minRole: "member",
        href: (p) => p.settings.index,
      },
      {
        id: "members",
        label: "team",
        icon: "UsersRound",
        minRole: "member",
        href: (p) => p.members,
      },
      {
        id: "channels",
        label: "channels",
        icon: "Plug",
        // The connections API is admin and above (whatsapp router `adminOnly`).
        minRole: "admin",
        href: (p) => p.channels,
      },
      {
        id: "integrations",
        label: "integrations",
        icon: "Webhook",
        // API keys and webhooks: `apikey: read` is admin and above.
        minRole: "admin",
        href: (p) => p.settings.integrations,
      },
      {
        id: "automation",
        label: "automation",
        icon: "Zap",
        // Rules and macros are managed by admins (inbox automation router).
        minRole: "admin",
        href: (p) => p.settings.automation,
      },
      {
        id: "billing",
        label: "billing",
        icon: "CreditCard",
        // Every role holds `billing: ["read"]` (packages/auth rbac/roles.ts).
        minRole: "member",
        href: (p) => p.settings.billing,
      },
      {
        id: "privacy",
        label: "dataPrivacy",
        icon: "Lock",
        // Any member reads the retention window; the page disables what
        // only the owner may do (export, changing retention).
        minRole: "member",
        // The audit log is below it.
        exact: false,
        href: (p) => p.settings.privacy,
      },
      {
        id: "audit",
        label: "auditLog",
        icon: "FileText",
        // `audit: read` is admin and above (packages/auth rbac/roles.ts).
        minRole: "admin",
        href: (p) => p.settings.audit,
      },
    ],
  },
];

/** Unknown or missing roles are treated as the plainest member. */
export const toNavRole = (role: unknown): MemberRole =>
  role === "owner" || role === "admin" ? role : "member";

export const canUseNav = (minRole: MemberRole, role: MemberRole) =>
  ROLE_RANK[role] >= ROLE_RANK[minRole];

/** Entries (and children) the role may use; a group with no children left is dropped. */
export const getVisibleNav = (
  role: MemberRole,
  entries: readonly NavEntry[] = NAV,
): NavEntry[] =>
  entries.flatMap((entry) => {
    if (!canUseNav(entry.minRole, role)) return [];
    if (!entry.children) return [entry];
    const children = getVisibleNav(role, entry.children);
    return children.length > 0 ? [{ ...entry, children }] : [];
  });

/** Whether the role may open the page behind a nav id (for page-level guards). */
export const canAccessNav = (id: NavId, role: MemberRole) => {
  const entry = NAV.flatMap((e) => [e, ...(e.children ?? [])]).find(
    (e) => e.id === id,
  );
  return entry ? canUseNav(entry.minRole, role) : false;
};

/** The settings sections (Workspace, Team, Channels, Integrations, Automation, Billing, Data & privacy, Audit log) the role may open. */
export const getSettingsNav = (role: MemberRole): readonly NavEntry[] =>
  getVisibleNav(role).find((entry) => entry.id === "settings")?.children ?? [];
