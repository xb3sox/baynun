import { EmailTemplate } from "../types";

import type { EmailVariables } from "../types";

const APP = "https://app.baynun.example";
const URL = `${APP}/dashboard`;

/**
 * Sample variables for every template, written as its sender writes them: the
 * brand test and previews. The scores and their reasons add up to 100.
 */
export const fixtures: EmailVariables = {
  [EmailTemplate.RESET_PASSWORD]: { url: `${APP}/api/auth/reset?token=abc` },
  [EmailTemplate.PASSWORD_CHANGED]: {
    url: `${APP}/en/auth/password/forgot`,
  },
  [EmailTemplate.MAGIC_LINK]: { url: `${APP}/api/auth/magic-link?token=abc` },
  [EmailTemplate.SIGN_IN_OTP]: { url: URL, otp: "123456" },
  [EmailTemplate.CONFIRM_EMAIL]: {
    url: `${APP}/api/auth/verify-email?token=eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImFAZXhhbXBsZS5jb20ifQ.c2lnbmF0dXJl&callbackURL=%2Fdashboard`,
  },
  [EmailTemplate.DELETE_ACCOUNT]: {
    url: `${APP}/en/auth/delete-account?token=abc`,
  },
  [EmailTemplate.CHANGE_EMAIL]: {
    url: `${APP}/api/auth/verify-email?token=abc`,
    newEmail: "new.owner@example.com",
  },
  [EmailTemplate.ORGANIZATION_INVITATION]: {
    url: `${APP}/auth/join?invitationId=abc`,
    inviter: "سارة",
    inviterEmail: "sara@reef.example",
    organization: "Al Reef Store",
  },
  [EmailTemplate.CONTACT_FORM]: {
    url: APP,
    name: "Noor",
    email: "noor@example.com",
    message: "هل يعمل الوكيل على موقعي؟\nShop: reef.example",
  },
  [EmailTemplate.APPOINTMENT_NOTICE]: {
    body: "Your appointment is confirmed for Thursday, 3 January 2030 at 1:30 pm (Riyadh time).",
  },
  [EmailTemplate.VISITOR_REPLY]: {
    store: "Al Reef Store",
    message: "نعم، المقاس متوفر.\nWe ship it tomorrow.",
    unsubscribeUrl: `${APP}/api/escalation/unsubscribe/abc?token=def`,
  },
  [EmailTemplate.AI_MARGIN_ALERT]: {
    url: `${APP}/admin/margins`,
    period: "2026-12",
    threshold: "50%",
    workspaces: [
      {
        name: "متجر الريف",
        margin: "32%",
        revenue: "$26.40",
        cost: "$17.95",
      },
      { name: "Noor Boutique", margin: "", revenue: "$0.00", cost: "$4.10" },
    ],
    totalSpend: "$1,240.00",
    spendCap: "$1,000.00",
  },
  [EmailTemplate.HEALTH_DIGEST]: {
    url: `${APP}/admin/health`,
    week: "2026-W50",
    needHelp: 2,
    total: 40,
    workspaces: [
      {
        name: "Al Reef Store",
        score: 25,
        reasons: [
          {
            signal: "activation",
            reason: "notActivated",
            points: 20,
            values: {},
          },
          {
            signal: "conversations",
            reason: "none",
            points: 20,
            values: { count: 0, previous: 0 },
          },
          {
            signal: "payments",
            reason: "failed",
            points: 20,
            values: { count: 1 },
          },
          {
            signal: "ownerLogin",
            reason: "idleLong",
            points: 15,
            values: { days: 41 },
          },
        ],
      },
      {
        name: "متجر نور",
        score: 70,
        reasons: [
          {
            signal: "handover",
            reason: "high",
            points: 15,
            values: { percent: 60, count: 12, total: 20 },
          },
          {
            signal: "conversations",
            reason: "dropped",
            points: 10,
            values: { count: 20, previous: 52 },
          },
          {
            signal: "quota",
            reason: "near",
            points: 5,
            values: { percent: 86, used: 86, limit: 100 },
          },
        ],
      },
    ],
  },
  [EmailTemplate.WAITLIST_CONFIRM]: { url: URL, unsubscribeUrl: `${URL}/out` },
  [EmailTemplate.WAITLIST_INVITE]: { url: URL, unsubscribeUrl: `${URL}/out` },
  [EmailTemplate.WAITLIST_LAUNCH]: { url: URL, unsubscribeUrl: `${URL}/out` },
  [EmailTemplate.WELCOME]: { url: URL },
  [EmailTemplate.TRIAL_ENDING]: { url: URL, endsOn: "12 January 2027" },
  [EmailTemplate.QUOTA_WARNING]: {
    url: URL,
    kind: "conversations",
    used: "400",
    limit: "500",
    resetsOn: "1 January 2027",
    hasHigherPlan: true,
  },
  [EmailTemplate.QUOTA_REACHED]: {
    url: URL,
    kind: "conversations",
    used: "500",
    limit: "500",
    resetsOn: "1 January 2027",
    hasHigherPlan: true,
  },
  [EmailTemplate.HANDOFF_WAITING]: {
    url: URL,
    agent: "Al Reef Store",
    workspace: "Noor Boutique",
  },
  [EmailTemplate.PAYMENT_FAILED]: {
    url: URL,
    amount: "449.00 SAR",
    plan: "Pro",
  },
  [EmailTemplate.PAYMENT_RECEIPT]: {
    url: URL,
    amount: "449.00 SAR",
    plan: "Pro",
    paidOn: "5 December 2026",
  },
  [EmailTemplate.PRICE_CHANGE]: {
    url: URL,
    previousAmount: "89.00 SAR",
    amount: "99.00 SAR",
    renewsOn: "5 January 2027",
  },
  [EmailTemplate.RENEWAL_NOTICE]: {
    url: URL,
    amount: "1,713.50 SAR",
    renewsOn: "5 January 2027",
  },
  [EmailTemplate.RENEWAL_OVERDUE]: {
    url: URL,
    amount: "99.00 SAR",
    downgradesOn: "12 January 2027",
    stage: "first",
  },
  [EmailTemplate.PLAN_DOWNGRADED]: { url: URL },
  [EmailTemplate.EXPORT_READY]: { url: URL, expiresOn: "12 December 2026" },
  [EmailTemplate.SECURITY_ALERT]: {
    url: URL,
    device: "Chrome on macOS",
    time: "5 December 2026, 10:00",
  },
  [EmailTemplate.WEEKLY_REPORT]: {
    url: URL,
    settingsUrl: `${URL}/settings`,
    workspace: "Al Reef Store",
    period: "29 November - 5 December 2026",
    conversations: "128",
    previousConversations: "97",
    resolutionRate: "82%",
    handedOff: "14",
    unanswered: "6",
    topics: ["shipping (41)", "الاسترجاع (22)"],
  },
  [EmailTemplate.WIN_BACK]: { url: URL, unsubscribeUrl: `${URL}/out` },
};
