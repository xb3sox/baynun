import { Suspense } from "react";

import { buttonVariants } from "@workspace/ui-web/button";

import { getLocale, getTranslation } from "~/lib/i18n";
import {
  HostedChatSkeleton,
  HostedChatView,
} from "~/modules/agents/components/hosted-chat-view";

import { ClaimPanel } from "./claim-panel";
import { CopyLinkButton } from "./copy-link-button";
import { demoPath } from "./links";

interface DemoReadyProps extends Pick<
  React.ComponentProps<typeof ClaimPanel>,
  "token" | "problem" | "isInviteOnly" | "account"
> {
  readonly domain: string;
  readonly expiresAt: string;
  readonly agent: { readonly slug: string; readonly workspaceSlug: string };
}

/**
 * The agent, ready to talk to, and beside it the way to keep it. On a phone
 * the chat takes the whole window and the way to keep it comes below.
 */
export async function DemoReady({
  domain,
  expiresAt,
  agent,
  token,
  ...claim
}: DemoReadyProps) {
  const [{ t, i18n }, locale] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
  ]);
  const expires = t("demo.page.expires", {
    date: new Intl.DateTimeFormat(i18n.language, {
      dateStyle: "long",
      numberingSystem: "latn",
      calendar: "gregory",
    }).format(new Date(expiresAt)),
  });

  return (
    <>
      <header className="h-14 shrink-0 border-b">
        <div className="mx-auto flex h-full w-full max-w-300 items-center gap-2 px-4 sm:gap-4 sm:px-6">
          <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
            <h1 className="truncate leading-tight font-semibold">
              {t("demo.page.title")}
            </h1>
            <p className="text-muted-foreground truncate text-xs sm:text-sm">
              <bdi dir="ltr">{domain}</bdi>
            </p>
          </div>
          <p className="text-muted-foreground hidden shrink-0 text-xs lg:block">
            {expires}
          </p>
          <CopyLinkButton
            path={`/${locale}${demoPath(token)}`}
            label={t("demo.page.copy")}
            copiedLabel={t("demo.page.copied")}
            failedLabel={t("demo.page.copyFailed")}
          />
          <a
            href="#demo-claim"
            className={buttonVariants({ size: "sm", className: "lg:hidden" })}
          >
            {t("demo.page.keep")}
          </a>
        </div>
      </header>
      <div className="mx-auto grid w-full max-w-300 sm:gap-8 sm:p-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="bg-card h-[calc(100svh-3.5rem)] min-h-120 min-w-0 overflow-hidden sm:h-[calc(100svh-6.5rem)] sm:rounded-xl sm:border">
          <Suspense fallback={<HostedChatSkeleton embedded />}>
            <HostedChatView
              embedded
              slug={agent.slug}
              workspaceSlug={agent.workspaceSlug}
            />
          </Suspense>
        </div>
        <ClaimPanel
          {...claim}
          token={token}
          className="scroll-mt-4 px-4 py-8 max-sm:border-t sm:px-0 sm:py-2"
        >
          <p className="text-muted-foreground mt-6 text-xs lg:hidden">
            {expires}
          </p>
        </ClaimPanel>
      </div>
    </>
  );
}
