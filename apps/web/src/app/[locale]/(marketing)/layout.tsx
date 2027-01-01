import { getSession } from "~/lib/auth/server";
import { getLocale } from "~/lib/i18n";
import { MARKETING_NAMESPACES } from "~/lib/providers/namespaces";
import { SegmentTranslations } from "~/lib/providers/translations";
import { SkipLink } from "~/modules/common/skip-link";
import { preloadHeadlineFont } from "~/modules/marketing/home/fonts";
import { Footer } from "~/modules/marketing/layout/footer/footer";
import { Header } from "~/modules/marketing/layout/header/header";

export default async function MainLayout(props: { children: React.ReactNode }) {
  // Before the session: it then goes out with the page's first bytes.
  preloadHeadlineFont(await getLocale());
  const session = await getSession();

  return (
    <SegmentTranslations namespaces={MARKETING_NAMESPACES}>
      <SkipLink />
      <Header initialSession={session} />
      <main
        id="main"
        tabIndex={-1}
        data-surface="site"
        className="flex w-full flex-1 flex-col outline-none"
      >
        {props.children}
      </main>
      <Footer />
    </SegmentTranslations>
  );
}
