import { notFound } from "next/navigation";

/**
 * Any unknown path under a locale. Without it Next falls through to
 * `global-not-found`, which cannot know the locale and so answered an
 * English URL in Arabic. This hands the 404 to the marketing
 * `not-found.tsx`, inside the site header and footer.
 */
export default function UnknownPath() {
  notFound();
}
