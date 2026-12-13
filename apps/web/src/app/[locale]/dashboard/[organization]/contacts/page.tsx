import { getMetadata } from "~/lib/metadata";
import { ContactsView } from "~/modules/contacts/components/contacts-view";

export const generateMetadata = getMetadata({
  title: "common:contacts",
  description: "dashboard:contacts.description",
});

export default function ContactsPage() {
  return <ContactsView />;
}
