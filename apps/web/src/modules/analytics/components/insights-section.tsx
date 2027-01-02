import { pathsConfig } from "~/config/paths";
import {
  HALVES,
  Pane,
  PANES,
  Section,
  ShareList,
} from "~/modules/analytics/components/insight-parts";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatCount } from "~/modules/overview/lib/format";

import type { Overview, T } from "~/modules/overview/components/overview-parts";

type Paths = ReturnType<typeof pathsConfig.dashboard.organization>;

/** More customers than this make a list longer than the parts beside it. */
const SHORT_LIST = 5;

const SENTIMENTS = ["positive", "neutral", "negative"] as const;

/**
 * Issue #477: what the analysis job extracted for the period's
 * conversations. First the customers someone should get back to, then what
 * they asked about and how they felt. One line while nothing is analysed.
 */
export function InsightsSection({
  t,
  insights,
  locale,
  paths,
  isAllEmpty = false,
}: {
  t: T;
  insights: Overview["insights"];
  locale: string;
  paths: Paths;
  /** How conversations ended is empty as well: this line speaks for both. */
  isAllEmpty?: boolean;
}) {
  const { sentiment, topics, followUp } = insights;
  const analyzed = sentiment.analyzed;
  const isLong = followUp.items.length > SHORT_LIST;
  return (
    <Section
      id="analytics-insights"
      testId="analytics-insights"
      title={t("analytics.insights.title")}
      description={
        analyzed > 0
          ? t("analytics.insights.description", {
              analyzed: formatCount(analyzed, locale),
            })
          : undefined
      }
    >
      {isInsightsEmpty(insights) ? (
        <p className="text-muted-foreground bg-card rounded-xl border px-4 py-3 text-sm md:px-5">
          {t(
            isAllEmpty
              ? "analytics.insights.emptyShared"
              : "analytics.insights.empty",
          )}
        </p>
      ) : (
        <div className={isLong ? HALVES : PANES}>
          <FollowUp t={t} followUp={followUp} locale={locale} paths={paths} />
          <div className={isLong ? "divide-y" : "contents"}>
            <Pane title={t("analytics.insights.topics.title")}>
              {topics.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t("analytics.insights.topics.empty")}
                </p>
              ) : (
                <ShareList
                  items={topics.map((row) => ({
                    key: row.topic,
                    label: row.topic,
                    value: row.conversations,
                  }))}
                  total={analyzed}
                  locale={locale}
                />
              )}
            </Pane>
            <Pane title={t("analytics.insights.sentiment.title")}>
              <ShareList
                items={SENTIMENTS.map((key) => ({
                  key,
                  label: t(`analytics.insights.sentiment.${key}`),
                  value: sentiment[key],
                }))}
                total={analyzed}
                locale={locale}
              />
            </Pane>
          </div>
        </div>
      )}
    </Section>
  );
}

export const isInsightsEmpty = (insights: Overview["insights"]) =>
  insights.sentiment.analyzed === 0 && insights.followUp.count === 0;

/** Each customer opens the conversation: the whole row answers. */
function FollowUp({
  t,
  followUp,
  locale,
  paths,
}: {
  t: T;
  followUp: Overview["insights"]["followUp"];
  locale: string;
  paths: Paths;
}) {
  const more = followUp.count - followUp.items.length;
  return (
    <Pane
      title={t("analytics.insights.followUp.title")}
      count={
        followUp.count > 0 ? formatCount(followUp.count, locale) : undefined
      }
    >
      {followUp.count === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("analytics.insights.followUp.empty")}
        </p>
      ) : (
        <ul
          className="-my-2 flex flex-col text-sm"
          data-testid="analytics-follow-up"
        >
          {followUp.items.map((item) => (
            <li
              key={item.id}
              className="hover:bg-muted/50 relative -mx-2 flex min-h-11 flex-col justify-center rounded-md px-2 py-1.5 transition-colors"
            >
              <TurboLink
                href={paths.inbox.conversation(item.id)}
                className="focus-visible:after:outline-ring truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid"
              >
                <bdi>
                  {item.contactName ??
                    item.title ??
                    t("home.attention.visitor")}
                </bdi>
              </TurboLink>
              {item.topic || item.sentiment ? (
                <span className="text-muted-foreground truncate text-xs">
                  {item.topic && <bdi>{item.topic}</bdi>}
                  {item.topic && item.sentiment && " · "}
                  {item.sentiment &&
                    t(`analytics.insights.sentiment.${item.sentiment}`)}
                </span>
              ) : null}
            </li>
          ))}
          {more > 0 ? (
            <li className="text-muted-foreground py-1.5 text-xs">
              {t("home.attention.more", { n: formatCount(more, locale) })}
            </li>
          ) : null}
        </ul>
      )}
    </Pane>
  );
}
