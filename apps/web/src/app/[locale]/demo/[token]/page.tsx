import { Suspense } from "react";

import { getDemoBotStatus, listClaimTargets } from "@workspace/api/demo";
import {
  hasAcceptedAgreement,
  isInviteOnlySignup,
} from "@workspace/auth/server";
import { buttonVariants } from "@workspace/ui-web/button";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { HostedChatView } from "~/modules/agents/components/hosted-chat-view";
import { AgreementCheckbox } from "~/modules/agreement/agreement-checkbox";
import { TurboLink } from "~/modules/common/turbo-link";
import { claimDemoAction } from "~/modules/marketing/demo/actions";
import { claimDescriptionKey } from "~/modules/marketing/demo/claim-copy";
import { CopyLinkButton } from "~/modules/marketing/demo/copy-link-button";
import { demoClaimPath, demoPath } from "~/modules/marketing/demo/links";
import { RefreshWhileReading } from "~/modules/marketing/demo/refresh-while-reading";

/** A demo link (issue #580): unlisted, never indexed. */
export const metadata = noindexMetadata;

type DemoStatus = Awaited<ReturnType<typeof getDemoBotStatus>>;

const loadDemo = async (token: string): Promise<DemoStatus | null> => {
  try {
    return await getDemoBotStatus(token);
  } catch {
    return null;
  }
};

/**
 * The demo page: progress while the store is read, then the demo agent's
 * chat with cited sources, the share link and "Claim this agent".
 */
export default async function DemoBotPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ claim?: string }>;
}) {
  const [{ token }, { claim }] = await Promise.all([params, searchParams]);
  const [{ t, i18n }, locale, demo] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
    loadDemo(token),
  ]);

  if (!demo) {
    return (
      <main className="mx-auto flex min-h-svh max-w-xl flex-col items-center justify-center gap-4 px-4 text-center">
        <h1 className="text-xl font-semibold">{t("demo.page.notFound")}</h1>
        <NewDemoLink label={t("demo.page.newDemo")} />
      </main>
    );
  }

  const date = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "long",
    numberingSystem: "latn",
    calendar: "gregory",
  });
  const ready = demo.status === "ready" && !!demo.agent;

  return (
    <main className="bg-background mx-auto flex min-h-svh w-full max-w-5xl flex-col gap-6 px-4 py-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold">{t("demo.page.title")}</h1>
          <p className="text-muted-foreground text-sm" dir="ltr">
            {demo.domain}
          </p>
          {ready && (
            <p className="text-sm font-medium" role="status">
              {t("demo.page.readyLabel")}
            </p>
          )}
          {ready && (
            <p className="text-muted-foreground text-sm">
              {t("demo.page.expires", {
                date: date.format(new Date(demo.expiresAt)),
              })}
            </p>
          )}
        </div>
        {ready && (
          <CopyLinkButton
            path={`/${locale}${demoPath(token)}`}
            label={t("demo.page.copy")}
            copiedLabel={t("demo.page.copied")}
          />
        )}
      </header>

      <div
        className={
          ready
            ? "grid gap-6 lg:grid-cols-[1fr_20rem]"
            : "mx-auto w-full max-w-xl"
        }
      >
        <section aria-live="polite" className="min-w-0">
          {demo.status === "ready" && demo.agent ? (
            <Suspense fallback={<Skeleton className="h-[70svh] w-full" />}>
              <HostedChatView
                slug={demo.agent.slug}
                workspaceSlug={demo.agent.workspaceSlug}
              />
            </Suspense>
          ) : (
            <div className="flex flex-col gap-3 rounded-lg border p-6">
              {(demo.status === "indexing" || demo.status === "ready") && (
                <RefreshWhileReading />
              )}
              <h2 className="text-lg font-semibold">
                {t(
                  `demo.page.${demo.status === "ready" ? "indexing" : demo.status}.title`,
                )}
              </h2>
              <p className="text-muted-foreground">
                {t(
                  `demo.page.${demo.status === "ready" ? "indexing" : demo.status}.description`,
                )}
              </p>
              {demo.status !== "indexing" && demo.status !== "ready" && (
                <NewDemoLink label={t("demo.page.newDemo")} />
              )}
            </div>
          )}
        </section>

        {/* Claimable once the store is read (its knowledge moves whole). */}
        {ready && <ClaimPanel token={token} locale={locale} claim={claim} />}
      </div>
    </main>
  );
}

const NewDemoLink = ({ label }: { readonly label: string }) => (
  <TurboLink
    href={pathsConfig.marketing.demo.index}
    className={buttonVariants({ variant: "outline" })}
  >
    {label}
  </TurboLink>
);

const CLAIM_MESSAGES = {
  failed: "demo.claim.failed",
  quota: "demo.claim.quota",
  forbidden: "demo.claim.forbidden",
  verify: "demo.claim.verify",
  agreement: "demo.claim.agreement",
} as const;

const isClaimMessage = (
  value: string | undefined,
): value is keyof typeof CLAIM_MESSAGES =>
  value !== undefined && Object.hasOwn(CLAIM_MESSAGES, value);

async function ClaimPanel({
  token,
  locale,
  claim,
}: {
  readonly token: string;
  readonly locale: string;
  readonly claim?: string;
}) {
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getSession(),
  ]);
  const targets = session?.user.emailVerified
    ? await listClaimTargets(session.user.id)
    : [];
  const asksAgreement =
    session?.user.emailVerified &&
    !(await hasAcceptedAgreement(session.user.id));
  const loginPath = `${pathsConfig.auth.login}?${new URLSearchParams({
    redirectTo: demoPath(token),
  })}`;

  return (
    <aside
      aria-labelledby="demo-claim-title"
      className="flex h-fit flex-col gap-3 rounded-lg border p-4"
      data-testid="demo-claim"
    >
      <h2 id="demo-claim-title" className="font-semibold">
        {t("demo.claim.title")}
      </h2>
      <p className="text-muted-foreground text-sm">
        {t(claimDescriptionKey(isInviteOnlySignup()))}
      </p>
      {isClaimMessage(claim) && claim !== "verify" && (
        <p role="alert" className="text-destructive text-sm">
          {t(CLAIM_MESSAGES[claim])}
        </p>
      )}
      {!session ? (
        <>
          <TurboLink href={demoClaimPath(token)} className={buttonVariants()}>
            {t("demo.claim.cta")}
          </TurboLink>
          <TurboLink
            href={loginPath}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("demo.claim.signIn")}
          </TurboLink>
        </>
      ) : !session.user.emailVerified ? (
        <p className="text-sm">{t("demo.claim.verify")}</p>
      ) : (
        <>
          {targets.length > 0 && (
            <form action={claimDemoAction} className="flex flex-col gap-2">
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="locale" value={locale} />
              {targets.map((target) => (
                <button
                  key={target.id}
                  type="submit"
                  name="workspaceId"
                  value={target.id}
                  className={buttonVariants({ variant: "outline" })}
                >
                  {t("demo.claim.into", { name: target.name })}
                </button>
              ))}
            </form>
          )}
          {/* Its own form: the agreement is only asked for a new workspace. */}
          <form action={claimDemoAction} className="flex flex-col gap-3">
            <input type="hidden" name="token" value={token} />
            <input type="hidden" name="locale" value={locale} />
            {asksAgreement && <AgreementCheckbox id="demo-claim-agreement" />}
            <button type="submit" className={buttonVariants()}>
              {t("demo.claim.newWorkspace")}
            </button>
          </form>
        </>
      )}
    </aside>
  );
}
