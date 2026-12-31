import { getSession } from "~/lib/auth/server";
import { MARKETING_NAMESPACES } from "~/lib/providers/namespaces";
import { SegmentTranslations } from "~/lib/providers/translations";
import { SkipLink } from "~/modules/common/skip-link";
import { Footer } from "~/modules/marketing/layout/footer/footer";
import { Header } from "~/modules/marketing/layout/header/header";

export default async function MainLayout(props: { children: React.ReactNode }) {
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
