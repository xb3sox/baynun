import { render } from "@react-email/render";

import { EmailTemplate } from "../types";
import { AiMarginAlert } from "./ai-margin-alert";
import { AppointmentNotice } from "./appointment-notice";
import { ChangeEmail } from "./auth/change-email";
import { ConfirmEmail } from "./auth/confirm-email";
import { DeleteAccount } from "./auth/delete-account";
import { MagicLink } from "./auth/magic-link";
import { OrganizationInvitation } from "./auth/organization-invitation";
import { PasswordChanged } from "./auth/password-changed";
import { ResetPassword } from "./auth/reset-password";
import { SignInOtp } from "./auth/sign-in-otp";
import { ContactForm } from "./contact-form";
import { HealthDigest } from "./health-digest";
import { ExportReady } from "./lifecycle/export-ready";
import { HandoffWaiting } from "./lifecycle/handoff-waiting";
import { PaymentFailed } from "./lifecycle/payment-failed";
import { PaymentReceipt } from "./lifecycle/payment-receipt";
import { PlanDowngraded } from "./lifecycle/plan-downgraded";
import { PriceChange } from "./lifecycle/price-change";
import { QuotaReached } from "./lifecycle/quota-reached";
import { QuotaWarning } from "./lifecycle/quota-warning";
import { RenewalNotice } from "./lifecycle/renewal-notice";
import { RenewalOverdue } from "./lifecycle/renewal-overdue";
import { SecurityAlert } from "./lifecycle/security-alert";
import { TrialEnding } from "./lifecycle/trial-ending";
import { WeeklyReport } from "./lifecycle/weekly-report";
import { Welcome } from "./lifecycle/welcome";
import { WinBack } from "./lifecycle/win-back";
import { VisitorReply } from "./visitor-reply";
import { WaitlistConfirm, WaitlistInvite, WaitlistLaunch } from "./waitlist";

import type { CommonEmailProps, EmailVariables } from "../types";

interface EmailTemplateComponent<T extends EmailTemplate> {
  (
    props: EmailVariables[T] & CommonEmailProps,
  ): Promise<React.ReactElement> | React.ReactElement;
  subject:
    | ((
        props: EmailVariables[T] & CommonEmailProps,
      ) => Promise<string> | string)
    | string;
}

export const templates: {
  [K in EmailTemplate]: EmailTemplateComponent<K>;
} = {
  [EmailTemplate.RESET_PASSWORD]: ResetPassword,
  [EmailTemplate.PASSWORD_CHANGED]: PasswordChanged,
  [EmailTemplate.MAGIC_LINK]: MagicLink,
  [EmailTemplate.SIGN_IN_OTP]: SignInOtp,
  [EmailTemplate.CONFIRM_EMAIL]: ConfirmEmail,
  [EmailTemplate.DELETE_ACCOUNT]: DeleteAccount,
  [EmailTemplate.CHANGE_EMAIL]: ChangeEmail,
  [EmailTemplate.ORGANIZATION_INVITATION]: OrganizationInvitation,
  [EmailTemplate.CONTACT_FORM]: ContactForm,
  [EmailTemplate.APPOINTMENT_NOTICE]: AppointmentNotice,
  [EmailTemplate.VISITOR_REPLY]: VisitorReply,
  [EmailTemplate.AI_MARGIN_ALERT]: AiMarginAlert,
  [EmailTemplate.WAITLIST_CONFIRM]: WaitlistConfirm,
  [EmailTemplate.WAITLIST_INVITE]: WaitlistInvite,
  [EmailTemplate.WAITLIST_LAUNCH]: WaitlistLaunch,
  [EmailTemplate.HEALTH_DIGEST]: HealthDigest,
  [EmailTemplate.WELCOME]: Welcome,
  [EmailTemplate.TRIAL_ENDING]: TrialEnding,
  [EmailTemplate.QUOTA_WARNING]: QuotaWarning,
  [EmailTemplate.QUOTA_REACHED]: QuotaReached,
  [EmailTemplate.HANDOFF_WAITING]: HandoffWaiting,
  [EmailTemplate.PAYMENT_FAILED]: PaymentFailed,
  [EmailTemplate.PAYMENT_RECEIPT]: PaymentReceipt,
  [EmailTemplate.PRICE_CHANGE]: PriceChange,
  [EmailTemplate.RENEWAL_NOTICE]: RenewalNotice,
  [EmailTemplate.RENEWAL_OVERDUE]: RenewalOverdue,
  [EmailTemplate.PLAN_DOWNGRADED]: PlanDowngraded,
  [EmailTemplate.EXPORT_READY]: ExportReady,
  [EmailTemplate.SECURITY_ALERT]: SecurityAlert,
  [EmailTemplate.WEEKLY_REPORT]: WeeklyReport,
  [EmailTemplate.WIN_BACK]: WinBack,
} as const;

/**
 * How the plain text differs from the library's: headings keep their letters
 * (a shop's name is not shouted), a person's message stands on its own, and a
 * row of facts is one "Label: value (detail)", with an empty line above a row
 * that has notes, each a "Text (value)".
 */
const TEXT_OPTIONS = {
  selectors: [
    { selector: "h1", options: { uppercase: false } },
    { selector: "h2", options: { uppercase: false } },
    {
      selector: "div[data-message]",
      format: "block",
      options: { leadingLineBreaks: 2, trailingLineBreaks: 2 },
    },
    {
      selector: "tr[data-fact]",
      format: "block",
      options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
    },
    {
      selector: 'tr[data-fact="group"]',
      format: "block",
      options: { leadingLineBreaks: 2, trailingLineBreaks: 1 },
    },
    {
      selector: "td[data-fact-label]",
      format: "inlineSurround",
      options: { suffix: ": " },
    },
    { selector: "td[data-fact-value]", format: "inline" },
    {
      selector: "span[data-fact-detail]",
      format: "inlineSurround",
      options: { prefix: "(", suffix: ")" },
    },
    { selector: "td[data-fact-note]", format: "inline" },
    {
      selector: "td[data-fact-note-value]",
      format: "inlineSurround",
      options: { prefix: " (", suffix: ")" },
    },
  ],
};

export const getTemplate = async <T extends EmailTemplate>({
  id,
  locale,
  variables,
}: {
  id: T;
  variables: EmailVariables[T];
  locale?: string;
}) => {
  const template = templates[id];
  const subject =
    typeof template.subject === "function"
      ? await template.subject({ ...variables, locale })
      : template.subject;
  const email = await template({ ...variables, locale });

  const html = await render(email);
  const text = await render(email, {
    plainText: true,
    htmlToTextOptions: TEXT_OPTIONS,
  });

  return { html, text, subject };
};
