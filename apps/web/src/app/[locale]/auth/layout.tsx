import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { AppSegmentProviders } from "~/lib/providers/app-segment";
import { MotionProvider } from "~/lib/providers/motion";
import { AuthChatVignette } from "~/modules/auth/layout/chat-vignette";
import { SkipLink } from "~/modules/common/skip-link";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";

/** Private area: never indexed (also disallowed in robots.txt). */
export const metadata = noindexMetadata;

export default async function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { t } = await getTranslation({ ns: "common" });

  return (
    <AppSegmentProviders>
      <MotionProvider>
        <SkipLink />
        <main
          id="main"
          tabIndex={-1}
          className="bg-background grid w-full flex-1 outline-none lg:grid-cols-2"
          data-consent-placement="auth"
        >
          <section className="flex min-w-0 flex-col items-center px-6 py-8 sm:px-10 lg:py-10">
            <header className="flex w-full max-w-md">
              <TurboLink
                href={pathsConfig.index}
                className="flex min-h-10 shrink-0 items-center"
              >
                <Logo name={t("wordmark")} className="h-8" />
              </TurboLink>
            </header>
            <div className="my-auto flex w-full max-w-md flex-col gap-6 py-10 sm:py-14">
              {children}
            </div>
          </section>

          {/* The image slot (login-04): the product on the Mirsal night stage. */}
          <aside
            aria-hidden
            className="night dark hidden min-w-0 flex-col items-center justify-center overflow-clip px-10 py-12 lg:flex"
          >
            <AuthChatVignette />
          </aside>
        </main>
      </MotionProvider>
    </AppSegmentProviders>
  );
}
