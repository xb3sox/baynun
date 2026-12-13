import { getMetadata } from "~/lib/metadata";
import { ContactView } from "~/modules/contacts/components/contact-view";

export const generateMetadata = getMetadata({
  title: "common:contacts",
  description: "dashboard:contacts.description",
});

export default async function ContactPage({
  params,
}: {
  params: Promise<{ contactId: string }>;
}) {
  const { contactId } = await params;
  return <ContactView contactId={contactId} />;
}
