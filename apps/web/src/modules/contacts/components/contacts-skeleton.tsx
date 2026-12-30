"use client";

import { useTranslation } from "@workspace/i18n";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

import { ContactsListSkeleton } from "./contacts-list";

/** The words of the page header, the same while loading and after. */
export function useContactsHeader() {
  const { t } = useTranslation("dashboard");
  return {
    title: t("contacts.title"),
    description: (
      <span className="max-sm:hidden">{t("contacts.description")}</span>
    ),
    // Title and actions share a line on a phone: the list starts higher.
    className:
      "max-sm:[&>div]:flex-row max-sm:[&>div]:items-center max-sm:[&>div]:justify-between",
  };
}

/** Holds the line of the header until the role says what goes in it. */
export function HeaderActionsSkeleton() {
  return <Skeleton aria-hidden className="h-11 w-18 rounded-md md:h-9" />;
}

export function ToolbarSkeleton() {
  return (
    <div aria-hidden className="flex items-center gap-2">
      <Skeleton className="h-11 flex-1 rounded-md md:h-9 md:max-w-80" />
      <Skeleton className="size-11 rounded-md md:h-9 md:w-24" />
    </div>
  );
}

/** The page before the workspace and its contacts are known. */
export function ContactsSkeleton() {
  const { t } = useTranslation("dashboard");
  const header = useContactsHeader();
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader {...header} actions={<HeaderActionsSkeleton />} />
      <div role="status" className="flex flex-col gap-4">
        <span className="sr-only">{t("contacts.loading")}</span>
        <ToolbarSkeleton />
        <ContactsListSkeleton />
      </div>
    </div>
  );
}
