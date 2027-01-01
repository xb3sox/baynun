import { cache } from "react";

import { getDemoBotStatus, listClaimTargets } from "@workspace/api/demo";
import {
  hasAcceptedAgreement,
  isInviteOnlySignup,
} from "@workspace/auth/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  DemoNotice,
  QuestionsToAsk,
} from "~/modules/marketing/demo/demo-notice";
import { DemoReady } from "~/modules/marketing/demo/demo-ready";
import { NewDemoLink } from "~/modules/marketing/demo/new-demo-link";
import { RefreshWhileReading } from "~/modules/marketing/demo/refresh-while-reading";

import type { Metadata } from "next";
import type { ClaimAccount } from "~/modules/marketing/demo/claim-panel";

type Demo = Awaited<ReturnType<typeof getDemoBotStatus>>;

/** `null` for a link we do not know. Any other problem is ours, not the link's. */
const loadDemo = cache(async (token: string): Promise<Demo | null> => {
  try {
    return await getDemoBotStatus(token);
  } catch (error) {
    if (
      error instanceof HttpException &&
      error.status === HttpStatusCode.NOT_FOUND
    ) {
      return null;
    }
    throw error;
  }
});

/** The chat opens only when there is an agent to talk to. */
const readyAgent = (demo: Demo | null) =>
  demo?.status === "ready" ? demo.agent : null;

const noticeKey = (demo: Demo) =>
  demo.status === "ready" ? "indexing" : demo.status;

interface DemoPageProps {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ claim?: string }>;
}

/** A demo link (issue #580): unlisted, never indexed. */
export async function generateMetadata({
  params,
}: DemoPageProps): Promise<Metadata> {
  const { token } = await params;
  const [{ t }, demo] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    loadDemo(token),
  ]);

  return {
    ...noindexMetadata,
    title: !demo
      ? t("demo.page.notFound")
      : readyAgent(demo)
        ? t("demo.page.title")
        : t(`demo.page.${noticeKey(demo)}.title`),
  };
}

/**
 * The demo page: progress while the store is read, then the demo agent's
 * chat with cited sources, the share link and "Claim this agent".
 */
export default async function DemoBotPage({
  params,
  searchParams,
}: DemoPageProps) {
  const [{ token }, { claim }] = await Promise.all([params, searchParams]);
  const [{ t }, demo] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    loadDemo(token),
  ]);
  const agent = readyAgent(demo);

  return (
    <main
      id="main"
      className={cn(
        "flex min-h-svh w-full flex-col",
        // The notice's own colours, also behind the space above it.
        !agent && "bg-card sm:bg-sidebar",
      )}
    >
      {/* Always here, so a change while someone waits is read out. */}
      <p role="status" className="sr-only">
        {agent ? t("demo.page.readyLabel") : null}
        {demo?.status === "failed" ? t("demo.page.failed.title") : null}
      </p>
      {!demo ? (
        <DemoNotice
          title={t("demo.page.notFound")}
          description={t("demo.page.expired.description")}
        >
          <NewDemoLink />
        </DemoNotice>
      ) : agent ? (
        // Claimable once the store is read (its knowledge moves whole).
        <DemoReady
          token={token}
          domain={demo.domain}
          expiresAt={demo.expiresAt}
          agent={agent}
          problem={claim}
          isInviteOnly={isInviteOnlySignup()}
          account={await loadAccount()}
        />
      ) : (
        <DemoNotice
          title={t(`demo.page.${noticeKey(demo)}.title`)}
          description={t(`demo.page.${noticeKey(demo)}.description`)}
        >
          {noticeKey(demo) === "indexing" ? (
            <>
              <RefreshWhileReading domain={demo.domain} />
              <QuestionsToAsk />
            </>
          ) : (
            <div className="flex flex-col gap-1">
              <NewDemoLink />
              {demo.status === "claimed" && (
                <TurboLink
                  href={pathsConfig.dashboard.user.index}
                  className={buttonVariants({ variant: "ghost" })}
                >
                  {t("demo.claim.signIn")}
                </TurboLink>
              )}
            </div>
          )}
        </DemoNotice>
      )}
    </main>
  );
}

/** Who would keep the agent, and where they may put it. */
const loadAccount = async (): Promise<ClaimAccount | null> => {
  const session = await getSession();
  if (!session) return null;

  const { id, email, emailVerified } = session.user;
  if (!emailVerified) {
    return { email, isVerified: false, targets: [], asksAgreement: false };
  }
  const [targets, hasAccepted] = await Promise.all([
    listClaimTargets(id),
    hasAcceptedAgreement(id),
  ]);
  return { email, isVerified: true, targets, asksAgreement: !hasAccepted };
};
