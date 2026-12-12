import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { DemoForm } from "~/modules/marketing/demo/demo-form";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

export const generateMetadata = getMetadata({
  title: "marketing:demo.title",
  description: "marketing:demo.description",
});

/** Try before signup (issue #580): a store URL in, a demo agent out. */
export default async function DemoPage() {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <Section>
      <SectionHeader>
        <SectionTitle as="h1">{t("demo.title")}</SectionTitle>
        <SectionDescription>{t("demo.description")}</SectionDescription>
      </SectionHeader>
      <div className="mx-auto w-full max-w-md">
        <DemoForm />
      </div>
    </Section>
  );
}
