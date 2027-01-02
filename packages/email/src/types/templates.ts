export interface CommonEmailProps {
  readonly locale?: string;
}

const AuthEmailTemplate = {
  RESET_PASSWORD: "reset-password",
  PASSWORD_CHANGED: "password-changed",
  MAGIC_LINK: "magic-link",
  SIGN_IN_OTP: "sign-in-otp",
  CONFIRM_EMAIL: "confirm-email",
  DELETE_ACCOUNT: "delete-account",
  CHANGE_EMAIL: "change-email",
  ORGANIZATION_INVITATION: "organization-invitation",
} as const;

type AuthEmailTemplate =
  (typeof AuthEmailTemplate)[keyof typeof AuthEmailTemplate];

type AuthEmailVariables = Record<
  Exclude<
    AuthEmailTemplate,
    | typeof AuthEmailTemplate.ORGANIZATION_INVITATION
    | typeof AuthEmailTemplate.SIGN_IN_OTP
  >,
  { url: string }
> & {
  [AuthEmailTemplate.SIGN_IN_OTP]: { url: string; otp: string };
  [AuthEmailTemplate.CHANGE_EMAIL]: {
    url: string;
    newEmail: string;
  };
  [AuthEmailTemplate.ORGANIZATION_INVITATION]: {
    url: string;
    inviter: string;
    /** Whoever gets the email can check who wrote it. */
    inviterEmail: string;
    organization: string;
  };
};

/** Product lifecycle emails (issue #127). */
const LifecycleEmailTemplate = {
  WELCOME: "welcome",
  TRIAL_ENDING: "trial-ending",
  QUOTA_WARNING: "quota-warning",
  QUOTA_REACHED: "quota-reached",
  HANDOFF_WAITING: "handoff-waiting",
  PAYMENT_FAILED: "payment-failed",
  PAYMENT_RECEIPT: "payment-receipt",
  PRICE_CHANGE: "price-change",
  RENEWAL_NOTICE: "renewal-notice",
  RENEWAL_OVERDUE: "renewal-overdue",
  PLAN_DOWNGRADED: "plan-downgraded",
  EXPORT_READY: "export-ready",
  SECURITY_ALERT: "security-alert",
  WEEKLY_REPORT: "weekly-report",
  WIN_BACK: "win-back",
} as const;

/**
 * The monthly limit a quota email is about (issue #1028). At the credit limit
 * every automatic reply stops; at the conversation limit only the replies in
 * new conversations.
 */
export type QuotaKind = "credits" | "conversations";

interface QuotaEmailVariables {
  url: string;
  kind: QuotaKind;
  used: string;
  limit: string;
  /** The UTC day both monthly limits start again. */
  resetsOn: string;
  /** Whether a bigger plan exists to move to. */
  hasHigherPlan: boolean;
}

/**
 * Dates, amounts and counts arrive formatted for the recipient's locale
 * (Latin digits, Gregorian dates; see docs/BRAND.md §7.2). `url` is the
 * email's one primary action.
 */
interface LifecycleEmailVariables {
  [LifecycleEmailTemplate.WELCOME]: { url: string };
  [LifecycleEmailTemplate.TRIAL_ENDING]: { url: string; endsOn: string };
  [LifecycleEmailTemplate.QUOTA_WARNING]: QuotaEmailVariables;
  [LifecycleEmailTemplate.QUOTA_REACHED]: QuotaEmailVariables;
  [LifecycleEmailTemplate.HANDOFF_WAITING]: {
    url: string;
    agent: string;
    /** Its name. Never the customer's name or words. */
    workspace?: string;
  };
  [LifecycleEmailTemplate.PAYMENT_FAILED]: {
    url: string;
    amount: string;
    plan: string;
  };
  [LifecycleEmailTemplate.PAYMENT_RECEIPT]: {
    url: string;
    amount: string;
    plan: string;
    paidOn: string;
  };
  [LifecycleEmailTemplate.PRICE_CHANGE]: {
    url: string;
    previousAmount: string;
    amount: string;
    renewsOn: string;
  };
  /** An annual renewal, 7 days before the year ends (issue #590). */
  [LifecycleEmailTemplate.RENEWAL_NOTICE]: {
    url: string;
    amount: string;
    renewsOn: string;
  };
  /** An unpaid renewal, before the workspace is downgraded (issue #378). */
  /**
   * Dunning (issue #670): sent on days 0, 3 and 6 of an unpaid renewal;
   * `final` is the last notice before the downgrade to Free.
   */
  [LifecycleEmailTemplate.RENEWAL_OVERDUE]: {
    url: string;
    amount: string;
    downgradesOn: string;
    stage: "first" | "reminder" | "final";
  };
  /** The unpaid renewal's workspace was downgraded to Free (issue #378). */
  [LifecycleEmailTemplate.PLAN_DOWNGRADED]: { url: string };
  /**
   * 14 days after a store canceled (issue #585): `url` is pricing,
   * `unsubscribeUrl` the page that stops win-back emails.
   */
  [LifecycleEmailTemplate.WIN_BACK]: { url: string; unsubscribeUrl: string };
  [LifecycleEmailTemplate.EXPORT_READY]: { url: string; expiresOn: string };
  [LifecycleEmailTemplate.SECURITY_ALERT]: {
    url: string;
    device: string;
    time: string;
  };
  /**
   * The weekly workspace report for owners and admins (issue #512). `url`
   * opens Analytics; `settingsUrl` is where the reader turns it off.
   */
  [LifecycleEmailTemplate.WEEKLY_REPORT]: {
    url: string;
    settingsUrl: string;
    workspace: string;
    period: string;
    conversations: string;
    previousConversations: string;
    /** "75%", or empty without conversations. */
    resolutionRate: string;
    handedOff: string;
    unanswered: string;
    /** The other three in the week before, as `resolutionRate` is written. */
    previous?: {
      resolutionRate: string;
      handedOff: string;
      unanswered: string;
    };
    /** "shipping (5)", busiest first; empty without analysed topics. */
    topics: string[];
  };
}

export const EmailTemplate = {
  ...AuthEmailTemplate,
  CONTACT_FORM: "contact-form",
  APPOINTMENT_NOTICE: "appointment-notice",
  VISITOR_REPLY: "visitor-reply",
  AI_MARGIN_ALERT: "ai-margin-alert",
  WAITLIST_CONFIRM: "waitlist-confirm",
  WAITLIST_INVITE: "waitlist-invite",
  WAITLIST_LAUNCH: "waitlist-launch",
  HEALTH_DIGEST: "health-digest",
  ...LifecycleEmailTemplate,
} as const;

export type EmailTemplate = (typeof EmailTemplate)[keyof typeof EmailTemplate];

/** What the team decided about an appointment request. */
export interface AppointmentNews {
  /** The business the customer asked. */
  store: string;
  status: "confirmed" | "rescheduled" | "rejected" | "cancelled";
  service: string | null;
  /** ISO 8601, for a confirmed or a new time. */
  at: string | null;
  /** IANA id, e.g. "Asia/Riyadh". */
  timeZone: string;
}

export type EmailVariables = AuthEmailVariables &
  LifecycleEmailVariables & {
    [EmailTemplate.CONTACT_FORM]: {
      /** The site the form was sent from; sources the logo. */
      url: string;
      name: string;
      email: string;
      message: string;
    };
    [EmailTemplate.APPOINTMENT_NOTICE]: {
      /** The translated notice, as stored in the conversation. */
      body: string;
      /** With it, the email says whose appointment it is, and when. */
      appointment?: AppointmentNews;
    };
    /** A teammate's reply to a customer who left the chat and an email. */
    [EmailTemplate.VISITOR_REPLY]: {
      /** The business the customer wrote to. */
      store: string;
      message: string;
      /** Stops emails about this one conversation. */
      unsubscribeUrl: string;
    };
    /**
     * AI cost vs revenue alert for the platform admins (issue #588). `url`
     * opens the admin margin report; amounts arrive formatted (USD).
     */
    [EmailTemplate.AI_MARGIN_ALERT]: {
      url: string;
      /** `YYYY-MM`, UTC. */
      period: string;
      /** The alert margin, e.g. "50%". */
      threshold: string;
      /** Workspaces newly below it; `margin` is empty without revenue. */
      workspaces: {
        name: string;
        margin: string;
        revenue: string;
        cost: string;
      }[];
      /** Total AI spend and the cap, or empty when the cap was not crossed. */
      totalSpend: string;
      spendCap: string;
    };
    /**
     * Weekly customer health digest for the platform admins (issue #586):
     * the riskiest stores, each with the signals that cost it points.
     * `url` opens the admin health list.
     */
    [EmailTemplate.HEALTH_DIGEST]: {
      url: string;
      /** ISO week, `YYYY-Www` (UTC). */
      week: string;
      /** Stores below the healthy score, of all stores. */
      needHelp: number;
      total: number;
      workspaces: {
        name: string;
        /** The store's page in the admin. */
        url?: string;
        /** 0 to 100, lower is riskier. */
        score: number;
        /** Signals that cost points, most first. */
        reasons: {
          /** `healthReasons.<signal>.<reason>` in the common namespace. */
          signal: string;
          reason: string;
          points: number;
          values: Record<string, number>;
        }[];
      }[];
    };
  } & {
    /**
     * Waitlist emails (issue #582). `url` is the one action (confirm, sign
     * up, open Baynun); `unsubscribeUrl` leaves the waitlist.
     */
    [
      K in
        | typeof EmailTemplate.WAITLIST_CONFIRM
        | typeof EmailTemplate.WAITLIST_INVITE
        | typeof EmailTemplate.WAITLIST_LAUNCH
    ]: {
      url: string;
      unsubscribeUrl: string;
    };
  };
