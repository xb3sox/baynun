import { cn } from "@workspace/ui";
import { Count } from "@workspace/ui-web/count";
import { EvidenceLanding, EvidenceLine } from "@workspace/ui-web/evidence-line";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";
import { Logo } from "~/modules/common/wordmark";

import styles from "./inbox-picture.module.css";
import { AgentBubble, CustomerBubble, Sample } from "./primitives";
import { Rich } from "./rich";

const VIEWS = [
  { id: "waiting", count: 2 },
  { id: "open", count: 7 },
  { id: "mine", count: 1 },
  { id: "unassigned", count: 6 },
  { id: "closed", count: 10 },
] as const;

const CUSTOMER_PAGES = [
  "contacts",
  "leads",
  "appointments",
  "missions",
] as const;

/** Waiting customers first, the longest wait on top (BRAND §4.5). */
const ROWS = [
  { id: "lama", by: "waiting", unread: 2 },
  { id: "sara", by: "waiting", isOpen: true },
  { id: "reem", by: "agent" },
  { id: "khalid", by: "agent" },
  { id: "visitor", by: "agent" },
  { id: "nouf", by: "agent" },
  { id: "amal", by: "team" },
] as const satisfies readonly {
  id: string;
  by: "waiting" | "agent" | "team";
  unread?: number;
  isOpen?: boolean;
}[];

/**
 * The whole conversation in the inbox, once, on the indigo band. A drawing of
 * the product with sample data: one image to assistive technology, nothing in
 * it takes focus. Its labels are the dashboard's own strings, so it follows
 * the product when a name changes.
 */
export const InboxPicture = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <section aria-labelledby="inbox-title" className={styles.show}>
      <figure>
        <div className={styles.head}>
          <h2 id="inbox-title" className="type-band text-balance">
            {t("landing.inbox.title")}
          </h2>
          <Sample as="figcaption" className="text-inherit" />
        </div>
        <div role="img" aria-label={t("landing.inbox.label")}>
          <div aria-hidden className={styles.app}>
            <AppBar />
            <AppMenu />
            <ConversationList />
            <Conversation />
          </div>
        </div>
      </figure>
    </section>
  );
};

const AppBar = async () => {
  const { t } = await getTranslation({ ns: ["common", "marketing"] });
  return (
    <div className={styles.bar}>
      <Icons.Menu className={cn(styles.menu, "size-5")} />
      <Logo name={t("common:wordmark")} />
      <span className={styles.shop}>
        {t("marketing:landing.picture.shop")}
        <Icons.ChevronsUpDown className="size-4" />
      </span>
      <span className={cn(styles.field, styles.find)}>
        <Icons.Search className="size-4" />
        {t("common:search")}
      </span>
      <span className={styles.tool}>
        <Icons.Bell className="size-5" />
      </span>
      <span className={styles.tool}>
        <Icons.UserRound className="size-5" />
      </span>
    </div>
  );
};

const AppMenu = async () => {
  const { t } = await getTranslation({ ns: ["common", "dashboard"] });
  return (
    <div className={styles.nav}>
      <p>
        <Icons.Home className="size-5" />
        {t("common:home")}
      </p>
      <p className="font-semibold">
        <Icons.Inbox className="size-5" />
        {t("dashboard:inbox.title")}
        <Count tone="warning" className={styles.end}>
          2
        </Count>
      </p>
      {VIEWS.map(({ id, count }) => (
        <p key={id} className={cn(styles.sub, id === "open" && styles.current)}>
          {t(`dashboard:inbox.views.${id}`)}
          <bdi
            className={cn(
              styles.end,
              id === "waiting" && "text-warning font-bold",
            )}
          >
            {count}
          </bdi>
        </p>
      ))}
      <p>
        <Icons.UsersRound className="size-5" />
        {t("common:customers")}
        <Icons.ChevronUp className={cn(styles.end, "size-4")} />
      </p>
      {CUSTOMER_PAGES.map((page) => (
        <p key={page} className={styles.sub}>
          {t(`common:${page}`)}
        </p>
      ))}
      <p>
        <Icons.Bot className="size-5" />
        {t("common:agents")}
      </p>
      <p>
        <Icons.ChartNoAxesGantt className="size-5" />
        {t("common:analytics")}
      </p>
      <p>
        <Icons.Settings className="size-5" />
        {t("common:settings")}
      </p>
    </div>
  );
};

const ConversationList = async () => {
  const { t } = await getTranslation({ ns: ["marketing", "dashboard"] });
  const by = {
    waiting: t("marketing:landing.inbox.waiting"),
    agent: t("marketing:landing.inbox.agent"),
    team: t("dashboard:agents.hostedTeamMember"),
  };
  return (
    <div className={styles.list}>
      <p className={styles.listHead}>
        <b>{t("dashboard:inbox.title")}</b>
        {t("dashboard:inbox.bulk.select")}
      </p>
      <div className={styles.filters}>
        <p className={cn(styles.field, "text-muted-foreground")}>
          <Icons.Search className="size-4" />
          {t("dashboard:inbox.searchPlaceholder")}
        </p>
        <p className={styles.field}>
          {t("dashboard:inbox.labels.filterAll")}
          <Icons.ChevronDown className="size-4" />
        </p>
      </div>
      {ROWS.map((row) => {
        const isWaiting = row.by === "waiting";
        return (
          <div
            key={row.id}
            className={cn(
              styles.row,
              isWaiting && styles.waits,
              "isOpen" in row && styles.open,
            )}
          >
            <b>{t(`marketing:landing.inbox.rows.${row.id}.name`)}</b>
            <span className={styles.when}>
              {t(`marketing:landing.inbox.rows.${row.id}.when`)}
            </span>
            <span className={styles.preview}>
              {t(`marketing:landing.inbox.rows.${row.id}.text`)}
            </span>
            <span className={styles.by}>
              <Icons.MessageCircle className="size-3.75" />
              {by[row.by]}
              {row.id === "sara" ? (
                <Tag>{t("marketing:landing.inbox.returnTag")}</Tag>
              ) : null}
            </span>
            {"unread" in row ? (
              <Count tone="warning" className="justify-self-end">
                {row.unread}
              </Count>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

const Conversation = async () => {
  const { t } = await getTranslation({ ns: ["marketing", "dashboard"] });
  const customer = t("marketing:landing.inbox.customer");
  const agent = t("marketing:landing.inbox.agent");
  const tag = <Tag>{t("marketing:landing.inbox.returnTag")}</Tag>;

  return (
    <div className={styles.talk}>
      <div className={styles.about}>
        <Icons.ArrowLeft
          className={cn(styles.back, "size-5 rtl:-scale-x-100")}
        />
        <div className={styles.name}>
          <p>
            <b>{customer}</b>
            <span className={styles.wide}>{tag}</span>
            <span className={styles.since}>
              {t("marketing:landing.inbox.since")}
            </span>
          </p>
          <p>
            <strong className="text-warning font-semibold">
              {t("marketing:landing.inbox.waiting")}
            </strong>
            <span className={styles.wide}>
              {t("dashboard:inbox.unassigned")}
            </span>
            <span className={styles.wide}>
              {t("dashboard:inbox.channels.widget")}
            </span>
          </p>
        </div>
        <span className={cn(styles.button, styles.main)}>
          {t("dashboard:inbox.actions.takeover")}
        </span>
        <span className={cn(styles.button, styles.wide)}>
          {t("dashboard:inbox.actions.resumeAi")}
        </span>
        <span className={cn(styles.button, styles.wide)}>
          {t("dashboard:inbox.actions.resolve")}
        </span>
        <span className={styles.tool}>
          <Icons.MoreHorizontal className="size-5" />
        </span>
      </div>

      <div className={styles.thread}>
        <div className={styles.facts}>
          <b>{t("dashboard:inbox.contact.title")}</b>
          <p>
            <span>{t("dashboard:inbox.contact.channel")}</span>
            {t("dashboard:inbox.channels.widget")}
          </p>
          <p>
            <span>{t("dashboard:inbox.contact.assignee")}</span>
            {t("dashboard:inbox.unassigned")}
          </p>
          <p>
            <span>{t("dashboard:inbox.labels.heading")}</span>
            {tag}
          </p>
          <div>
            <span className={styles.button}>
              {t("dashboard:inbox.bulk.assign")}
            </span>
            <span className={styles.button}>
              {t("dashboard:inbox.labels.edit")}
            </span>
          </div>
        </div>

        <div className={styles.message}>
          <By who={customer} at="12:31" />
          <CustomerBubble>
            {t("marketing:landing.steps.chat.reason")}
          </CustomerBubble>
        </div>
        <div className={cn(styles.message, styles.reply)}>
          <By who={agent} at="12:31" />
          <AgentBubble>{t("marketing:landing.steps.chat.ask")}</AgentBubble>
        </div>
        <div className={styles.joined}>
          <By who={customer} at="12:33" />
          <EvidenceLine
            place="inbox"
            hasWordsAfter
            relation={t("marketing:landing.inbox.nameAndOrder")}
            message={<Rich k="landing.steps.chat.details" />}
            record={
              <>
                <p className={styles.label}>
                  {t("marketing:landing.inbox.nameAndOrder")}
                </p>
                <p className="evidence-line">
                  <Rich k="landing.inbox.record" />
                </p>
              </>
            }
          />
        </div>
        <div className={cn(styles.message, styles.reply)}>
          <By who={agent} at="12:33" />
          <AgentBubble>{t("marketing:landing.steps.chat.saved")}</AgentBubble>
        </div>
        <div className={styles.joined}>
          <By who={customer} at="12:34" />
          <EvidenceLine
            place="inbox"
            tone="warning"
            index={1}
            relation={t("marketing:landing.inbox.since")}
            message={<Rich k="landing.steps.chat.person" />}
            record={
              <>
                <p className={styles.label}>
                  {t("marketing:landing.inbox.since")}
                </p>
                <div className="text-warning">
                  <EvidenceLanding>
                    {t("marketing:landing.inbox.waiting")}
                  </EvidenceLanding>
                </div>
              </>
            }
          />
        </div>
        <p className={cn(styles.message, styles.stop)}>
          {t("marketing:landing.steps.chat.paused")}
        </p>
        <div className={cn(styles.message, styles.reply)}>
          <By who={t("marketing:landing.inbox.noteBy")} at="12:37" />
          <p className={styles.note}>{t("marketing:landing.inbox.note")}</p>
        </div>
      </div>

      <div className={styles.write}>
        <p className={styles.modes}>
          <span>{t("dashboard:inbox.composer.replyLabel")}</span>
          <span>{t("dashboard:inbox.composer.noteLabel")}</span>
        </p>
        <p className={styles.hint}>
          {t("dashboard:inbox.composer.takeoverHint")}
        </p>
        <p className={styles.box}>
          {t("dashboard:inbox.composer.replyPlaceholder")}
          <span className={cn(styles.button, styles.main)}>
            {t("dashboard:inbox.composer.send")}
          </span>
        </p>
      </div>
      <div className={styles.rate}>
        {t("dashboard:inbox.rating.label")}
        <div>
          <span className={styles.button}>
            <Icons.ThumbsUp className="size-4.5" />
          </span>
          <span className={styles.button}>
            <Icons.ThumbsDown className="size-4.5" />
          </span>
        </div>
      </div>
    </div>
  );
};

const Tag = ({ children }: { children: React.ReactNode }) => (
  <span className={styles.tag}>{children}</span>
);

const By = async ({ who, at }: { who: string; at: string }) => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <p className={styles.sender}>
      {who} <bdi>{t("landing.inbox.time", { time: at })}</bdi>
    </p>
  );
};
