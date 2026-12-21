import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { appConfig } from "~/config/app";
import { claims } from "~/config/claims";
import { getTranslation } from "~/lib/i18n";
import { buildEmbedSnippet } from "~/modules/agents/lib/deploy";

import { FeatureTabs } from "./feature-tabs";
import { Agent, Customer } from "./hero-demo";
import { Container, ExampleTag, SectionTitle, SourceChip } from "./primitives";

import type { ReactNode } from "react";

const SAMPLE_SITE = "https://example.sa";
const SAMPLE_AGENT_ID = "agt_your_agent";

const SOURCES = [
  { key: "site", icon: Icons.Globe2 },
  { key: "shipping", icon: Icons.FileText },
  { key: "faq", icon: Icons.FileText },
] as const;

type Translate = Awaited<ReturnType<typeof getTranslation>>["t"];

interface FeatureSpec {
  value: "train" | "answer" | "handoff" | "leads";
  icon: ReactNode;
  window: ReactNode;
  aside?: ReactNode;
}

/**
 * What Baynun does (#279), the "how it works" target: one tabbed section,
 * Train → Answer → Hand off → Leads, each tab a product window on the
 * page's neutral background (the hero's style, #278). The windows are
 * static, server-rendered and built from the app's own pieces with sample
 * data; the tabs only animate on change (FeatureTabs).
 */
export const Features = async () => {
  const { t } = await getTranslation({ ns: ["marketing", "dashboard"] });

  const tabs: readonly FeatureSpec[] = [
    { value: "train", icon: <Icons.BookOpen />, window: <TrainWindow t={t} /> },
    {
      value: "answer",
      icon: <Icons.MessageCircle />,
      window: <AnswerWindow t={t} />,
      aside: <Channels t={t} />,
    },
    {
      value: "handoff",
      icon: <Icons.Headset />,
      window: <HandoffWindow t={t} />,
    },
    {
      value: "leads",
      icon: <Icons.UserRoundPlus />,
      window: <LeadsWindow t={t} />,
    },
  ];

  return (
    <section
      id="how-it-works"
      aria-labelledby="features-title"
      className="scroll-mt-20 py-20 sm:py-28"
    >
      <Container className="flex flex-col gap-10 sm:gap-14">
        <div className="reveal grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)] lg:items-end lg:gap-16">
          <SectionTitle
            id="features-title"
            text={t("landing.features.title")}
          />
          <p className="text-muted-foreground max-w-xl text-base text-pretty sm:text-lg">
            {t("landing.features.body")}
          </p>
        </div>

        <FeatureTabs
          label={t("landing.features.tabsLabel")}
          tabs={tabs.map(({ value, icon, window, aside }) => ({
            value,
            icon,
            label: t(`landing.features.tabs.${value}.label`),
            panel: (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)] lg:items-start lg:gap-12">
                <div className="flex flex-col gap-3 lg:pt-6">
                  <h3 className="font-heading text-xl font-bold text-balance">
                    {t(`landing.features.tabs.${value}.title`)}
                  </h3>
                  <p className="text-muted-foreground text-base text-pretty">
                    {t(`landing.features.tabs.${value}.body`)}
                  </p>
                  {aside}
                  <ExampleTag className="mt-2">
                    {t("landing.example")}
                  </ExampleTag>
                </div>
                <ProductWindow
                  label={t(`landing.features.tabs.${value}.windowLabel`)}
                >
                  {window}
                </ProductWindow>
              </div>
            ),
          }))}
        />
      </Container>
    </section>
  );
};

/** The hero's card surface: the app's border, radius and large elevation. */
const ProductWindow = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div
    role="group"
    aria-label={label}
    className="bg-card text-card-foreground flex flex-col gap-3 rounded-2xl border p-2.5 text-sm shadow-(--elevation-lg) sm:gap-4 sm:p-4"
  >
    {children}
  </div>
);

/** A titled group inside a window, as in the hero scene. */
const Pane = ({
  title,
  icon,
  className,
  children,
}: {
  title: string;
  icon: ReactNode;
  className?: string;
  children: ReactNode;
}) => (
  <div className={cn("bg-muted flex flex-col gap-2 rounded-xl p-3", className)}>
    <p className="text-muted-foreground flex items-center gap-2 px-1 text-sm font-medium [&_svg]:size-4">
      {icon}
      {title}
    </p>
    {children}
  </div>
);

/** Train: the site link, the sources it read, the one line to paste. */
const TrainWindow = ({ t }: { t: Translate }) => {
  const snippet = buildEmbedSnippet(
    appConfig.url.replace(/\/+$/, ""),
    SAMPLE_AGENT_ID,
  );
  return (
    <>
      <Pane
        title={t("landing.features.tabs.train.field")}
        icon={<Icons.Globe2 aria-hidden />}
      >
        <span className="bg-card flex h-10 items-center rounded-lg border px-3">
          <span dir="ltr" className="truncate font-mono">
            {SAMPLE_SITE}
          </span>
        </span>
      </Pane>
      <Pane
        title={t("landing.grounded.panel")}
        icon={<Icons.BookOpen aria-hidden />}
      >
        <ul className="flex flex-col gap-1.5">
          {SOURCES.map(({ key, icon: Icon }) => (
            <li
              key={key}
              className="bg-card flex items-center gap-2.5 rounded-lg px-3 py-2.5"
            >
              <Icon aria-hidden className="text-primary size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {t(`landing.grounded.sources.${key}`)}
              </span>
              <span className="text-success inline-flex shrink-0 items-center gap-1 text-xs font-medium">
                <Icons.Check aria-hidden className="size-3.5" />
                {t("landing.grounded.ready")}
              </span>
            </li>
          ))}
        </ul>
      </Pane>
      <Pane
        title={t("landing.features.tabs.train.codeLabel")}
        icon={<Icons.Code aria-hidden />}
      >
        <pre
          dir="ltr"
          className="bg-card rounded-lg p-3 text-start font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
        >
          <code>{snippet}</code>
        </pre>
      </Pane>
    </>
  );
};

/** Answer: a dialect question answered with its source, then an honest gap. */
const AnswerWindow = ({ t }: { t: Translate }) => {
  const customer = t("landing.demo.customer");
  const agent = t("landing.demo.aiChip");
  const thinking = t("landing.demo.thinking");
  return (
    <ChatPane t={t}>
      <ol className="flex flex-col gap-3">
        <li className="flex justify-end">
          <Badge variant="outline">
            {t("landing.features.tabs.answer.dialect")}
          </Badge>
        </li>
        <Customer
          label={customer}
          text={t("landing.features.tabs.answer.q")}
          lang="ar"
          ms={0}
        />
        <Agent
          label={agent}
          thinking={thinking}
          text={t("landing.features.tabs.answer.a")}
          lang="ar"
          ms={0}
        >
          <span className="ms-1 inline-flex">
            <SourceChip
              label={t("landing.demo.source")}
              name={t("landing.grounded.sources.shipping")}
            />
          </span>
        </Agent>
        <Customer
          label={customer}
          text={t("landing.features.tabs.answer.unsureQ")}
          ms={0}
        />
        <Agent
          label={agent}
          thinking={thinking}
          text={t("landing.demo.a2")}
          ms={0}
        />
      </ol>
      <p className="text-muted-foreground border-t pt-3 text-xs">
        {t("landing.features.tabs.answer.gloss")}
      </p>
    </ChatPane>
  );
};

/** Where the agent answers: the website today, WhatsApp once it launches (#112). */
const Channels = ({ t }: { t: Translate }) => {
  const items = [
    { key: "website", isLive: true },
    { key: "whatsapp", isLive: claims.whatsappLive },
  ] as const;
  return (
    <div className="flex flex-col gap-2 pt-1">
      <p className="text-sm font-semibold">
        {t("landing.features.channels.label")}
      </p>
      <ul className="flex flex-wrap gap-2">
        {items.map(({ key, isLive }) => (
          <li
            key={key}
            className="bg-card flex items-center gap-2 rounded-full border py-1 ps-3 pe-1 text-sm"
          >
            {t(`landing.features.channels.${key}`)}
            <Badge variant={isLive ? "success" : "secondary"}>
              {t(
                isLive
                  ? "landing.features.channels.available"
                  : "landing.features.channels.soon",
              )}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** Hand off: the customer asks for a person; the chat waits in the inbox. */
const HandoffWindow = ({ t }: { t: Translate }) => {
  const rows = [
    {
      key: "handoff",
      name: t("landing.handoff.customerName"),
      preview: t("landing.demo.q3"),
      state: t("dashboard:inbox.handling.waiting"),
      isWaiting: true,
    },
    {
      key: "two",
      name: t("landing.inbox.rows.two.name"),
      preview: t("landing.inbox.rows.two.preview"),
      state: t("landing.demo.aiChip"),
      isWaiting: false,
    },
    {
      key: "three",
      name: t("landing.inbox.rows.three.name"),
      preview: t("landing.inbox.rows.three.preview"),
      state: t("dashboard:inbox.handling.closed"),
      isWaiting: false,
    },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
      <ChatPane t={t}>
        <ol className="flex flex-col gap-3">
          <Customer
            label={t("landing.demo.customer")}
            text={t("landing.demo.q3")}
            ms={0}
          />
          <Agent
            label={t("landing.demo.aiChip")}
            thinking={t("landing.demo.thinking")}
            text={t("landing.features.tabs.handoff.a")}
            ms={0}
          />
          <li className="bg-secondary text-secondary-foreground flex items-start gap-2 rounded-lg px-3 py-2 text-xs">
            <Icons.Headset
              aria-hidden
              className="text-warning size-4 shrink-0"
            />
            <span>{t("landing.demo.handoff")}</span>
          </li>
        </ol>
      </ChatPane>
      <Pane
        title={t("landing.handoff.inbox")}
        icon={<Icons.Inbox aria-hidden />}
      >
        <ul className="flex flex-col gap-1">
          {rows.map((row) => (
            <li
              key={row.key}
              className={cn(
                "flex flex-col gap-0.5 rounded-lg px-3 py-2.5",
                row.isWaiting && "bg-card ring-border ring-1",
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{row.name}</span>
                <span
                  className={cn(
                    "shrink-0 text-xs",
                    row.isWaiting
                      ? "bg-warning text-warning-foreground rounded-full px-2 py-0.5 font-medium"
                      : "text-muted-foreground",
                  )}
                >
                  {row.state}
                </span>
              </span>
              <span className="text-muted-foreground truncate text-xs">
                <bdi dir="auto">{row.preview}</bdi>
              </span>
              {row.isWaiting ? (
                <span
                  className={buttonVariants({
                    size: "sm",
                    className: "mt-2 h-8 w-fit text-xs",
                  })}
                >
                  {t("dashboard:inbox.actions.takeover")}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </Pane>
    </div>
  );
};

/** Leads: a visitor requests an appointment in chat; the lead and the request your team sees. */
const LeadsWindow = ({ t }: { t: Translate }) => (
  <>
    <ChatPane t={t} name={t("landing.features.tabs.leads.uxClinicName")}>
      <ol className="flex flex-col gap-3">
        <Customer
          label={t("landing.demo.customer")}
          text={t("landing.features.tabs.leads.chat.q")}
          ms={0}
        />
        <Agent
          label={t("landing.demo.aiChip")}
          thinking={t("landing.demo.thinking")}
          text={t("landing.features.tabs.leads.chat.a")}
          ms={0}
        />
      </ol>
    </ChatPane>
    <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
      <div className="bg-muted flex flex-col gap-3 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-semibold">
            <Icons.UserRoundPlus aria-hidden className="text-primary size-4" />
            {t("landing.features.tabs.leads.lead.title")}
          </span>
          <Badge variant="secondary">{t("dashboard:leads.status.new")}</Badge>
        </div>
        <dl className="grid gap-2">
          {(["name", "phone", "interest"] as const).map((field) => (
            <div key={field} className="flex justify-between gap-3">
              <dt className="text-muted-foreground">
                {t(`dashboard:leads.fields.${field}`)}
              </dt>
              <dd
                dir={field === "phone" ? "ltr" : undefined}
                className={cn(
                  "font-medium",
                  field === "phone" && "font-mono tabular-nums",
                )}
              >
                {t(`landing.features.tabs.leads.lead.${field}`)}
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground flex items-center gap-1.5 border-t pt-3 text-xs">
          <Icons.MessageCircle aria-hidden className="size-3.5" />
          {t("landing.features.tabs.leads.lead.from")}
        </p>
      </div>
      <div className="bg-muted flex flex-col gap-3 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-semibold">
            <Icons.Calendar aria-hidden className="text-primary size-4" />
            {t("landing.features.tabs.leads.appointment.title")}
          </span>
          <span className="bg-warning text-warning-foreground rounded-full px-2 py-0.5 text-xs font-medium">
            {t("dashboard:appointments.status.requested")}
          </span>
        </div>
        <p className="font-heading text-xl font-bold whitespace-nowrap tabular-nums">
          {t("landing.features.tabs.leads.appointment.when")}
        </p>
        <p className="text-muted-foreground">
          {t("landing.features.tabs.leads.appointment.service")}
          {" · "}
          {t("landing.features.tabs.leads.lead.name")}
        </p>
      </div>
    </div>
  </>
);

/** The website chat, following the theme (#885), as in the hero. */
const ChatPane = ({
  t,
  name,
  children,
}: {
  t: Translate;
  name?: string;
  children: ReactNode;
}) => (
  <div className="bg-card text-card-foreground flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border">
    <div className="bg-secondary text-secondary-foreground flex items-center gap-3 border-b px-4 py-3">
      <span
        aria-hidden
        className="bg-glow text-glow-foreground flex size-8 shrink-0 items-center justify-center rounded-lg"
      >
        <Icons.MessageCircle className="size-4" />
      </span>
      <p className="min-w-0 flex-1 truncate font-semibold">
        {name ?? t("landing.demo.agentName")}
      </p>
      <span className="bg-foreground/10 shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium">
        {t("landing.demo.aiChip")}
      </span>
    </div>
    <div className="flex flex-col gap-3 px-4 pb-4">{children}</div>
  </div>
);
