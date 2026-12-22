import { ScopedTranslations } from "@workspace/i18n";

import { getLocale } from "~/lib/i18n";
import { hostedTranslations } from "~/lib/providers/hosted-translations";

export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getLocale();
  const resources = await hostedTranslations(locale);
  return (
    <ScopedTranslations locale={locale} resources={resources}>
      <div className="contents" data-consent-placement="chat">
        {children}
      </div>
    </ScopedTranslations>
  );
}
