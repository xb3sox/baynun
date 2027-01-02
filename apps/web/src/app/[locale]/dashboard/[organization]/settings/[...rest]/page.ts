import { notFound } from "next/navigation";

/**
 * Any unknown settings address. Without it Next answers with the public
 * site's not-found page; this one keeps the menu and the section list.
 */
export default function UnknownSettingsPath() {
  notFound();
}
