const ADMIN_PREFIX = "/admin";
const AUTH_PREFIX = "/auth";
const BLOG_PREFIX = "/blog";
const DASHBOARD_PREFIX = "/dashboard";
const SETUP_PREFIX = "/setup";
const DOCS_PREFIX = "/docs";
const CHANGELOG_PREFIX = "/changelog";
const LEGAL_PREFIX = "/legal";
const COMPARE_PREFIX = "/compare";
const ALTERNATIVES_PREFIX = "/alternatives";

const API_PREFIX = "/api";

const pathsConfig = {
  index: "/",
  admin: {
    index: ADMIN_PREFIX,
    users: {
      index: `${ADMIN_PREFIX}/users`,
      user: (id: string) => `${ADMIN_PREFIX}/users/${id}`,
    },
    organizations: {
      index: `${ADMIN_PREFIX}/organizations`,
      organization: (slug: string) => `${ADMIN_PREFIX}/organizations/${slug}`,
    },
    customers: {
      index: `${ADMIN_PREFIX}/customers`,
      customer: (id: string) => `${ADMIN_PREFIX}/customers/${id}`,
    },
    margins: {
      index: `${ADMIN_PREFIX}/margins`,
    },
    waitlist: {
      index: `${ADMIN_PREFIX}/waitlist`,
    },
    demo: {
      index: `${ADMIN_PREFIX}/demo`,
    },
    health: {
      index: `${ADMIN_PREFIX}/health`,
    },
    cancellations: {
      index: `${ADMIN_PREFIX}/cancellations`,
    },
    challenge: {
      index: `${ADMIN_PREFIX}/challenge`,
    },
  },
  marketing: {
    pricing: "/pricing",
    contact: "/contact",
    /** Demo agent from a store URL (issue #580); `/demo/<token>` is a demo. */
    demo: {
      index: "/demo",
    },
    security: "/security",
    challenge: "/challenge",
    blog: {
      index: BLOG_PREFIX,
      post: (slug: string) => `${BLOG_PREFIX}/${slug}`,
    },
    docs: {
      index: DOCS_PREFIX,
      article: (slug: string) => `${DOCS_PREFIX}/${slug}`,
    },
    changelog: {
      index: CHANGELOG_PREFIX,
      entry: (slug: string) => `${CHANGELOG_PREFIX}#${slug}`,
      rss: `${CHANGELOG_PREFIX}/rss.xml`,
    },
    legal: (slug: string) => `${LEGAL_PREFIX}/${slug}`,
    compare: (slug: string) => `${COMPARE_PREFIX}/${slug}`,
    alternatives: (slug: string) => `${ALTERNATIVES_PREFIX}/${slug}`,
  },
  auth: {
    login: `${AUTH_PREFIX}/login`,
    register: `${AUTH_PREFIX}/register`,
    join: `${AUTH_PREFIX}/join`,
    forgotPassword: `${AUTH_PREFIX}/password/forgot`,
    updatePassword: `${AUTH_PREFIX}/password/update`,
    error: `${AUTH_PREFIX}/error`,
  },
  /** First run and new agents, outside the dashboard shell. */
  setup: {
    index: SETUP_PREFIX,
    organization: (slug: string) => `${SETUP_PREFIX}/${slug}`,
  },
  /** Printable tax invoice (outside the dashboard shell, for printing). */
  invoice: (organizationSlug: string, invoiceId: string) =>
    `/invoice/${organizationSlug}/${invoiceId}`,
  dashboard: {
    user: {
      index: DASHBOARD_PREFIX,
      settings: {
        index: `${DASHBOARD_PREFIX}/settings`,
        security: `${DASHBOARD_PREFIX}/settings/security`,
        billing: `${DASHBOARD_PREFIX}/settings/billing`,
      },
    },
    organization: (slug: string) => ({
      index: `${DASHBOARD_PREFIX}/${slug}`,
      analytics: `${DASHBOARD_PREFIX}/${slug}/analytics`,
      /** Per team member and per team numbers (issue #519). */
      analyticsTeam: `${DASHBOARD_PREFIX}/${slug}/analytics/team`,
      agents: {
        index: `${DASHBOARD_PREFIX}/${slug}/agents`,
        /** A new agent goes through the same set-up as the first one. */
        new: `${SETUP_PREFIX}/${slug}`,
        /** The agent home: the Test tab. */
        detail: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}`,
        knowledge: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/knowledge`,
        unanswered: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/knowledge/unanswered`,
        behaviour: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/behaviour`,
        flows: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/flows`,
        actions: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/actions`,
        /** Simulated-customer tests (issue #511). */
        evals: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/evals`,
        releases: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/releases`,
        settings: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/settings`,
        deploy: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/deploy`,
        /** Channels live on the Deploy tab. */
        channels: (agentId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/agents/${agentId}/deploy#channels`,
      },
      inbox: {
        index: `${DASHBOARD_PREFIX}/${slug}/inbox`,
        conversation: (conversationId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/inbox/${conversationId}`,
      },
      channels: `${DASHBOARD_PREFIX}/${slug}/settings/channels`,
      contacts: {
        index: `${DASHBOARD_PREFIX}/${slug}/contacts`,
        contact: (contactId: string) =>
          `${DASHBOARD_PREFIX}/${slug}/contacts/${contactId}`,
      },
      leads: `${DASHBOARD_PREFIX}/${slug}/leads`,
      appointments: `${DASHBOARD_PREFIX}/${slug}/appointments`,
      /** Outbound follow-up missions (issue #647). */
      missions: `${DASHBOARD_PREFIX}/${slug}/missions`,
      newMission: `${DASHBOARD_PREFIX}/${slug}/missions/new`,
      mission: (missionId: string) =>
        `${DASHBOARD_PREFIX}/${slug}/missions/${missionId}`,
      settings: {
        index: `${DASHBOARD_PREFIX}/${slug}/settings`,
        billing: `${DASHBOARD_PREFIX}/${slug}/settings/billing`,
        integrations: `${DASHBOARD_PREFIX}/${slug}/settings/integrations`,
        automation: `${DASHBOARD_PREFIX}/${slug}/settings/automation`,
        privacy: `${DASHBOARD_PREFIX}/${slug}/settings/privacy`,
        audit: `${DASHBOARD_PREFIX}/${slug}/settings/audit`,
      },
      members: `${DASHBOARD_PREFIX}/${slug}/settings/team`,
    }),
  },
} as const;

export {
  pathsConfig,
  DASHBOARD_PREFIX,
  ADMIN_PREFIX,
  BLOG_PREFIX,
  DOCS_PREFIX,
  AUTH_PREFIX,
  API_PREFIX,
  LEGAL_PREFIX,
};
