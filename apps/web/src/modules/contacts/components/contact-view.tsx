"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { UnsavedChanges } from "~/modules/common/forms/unsaved";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf, RecordsApiError } from "~/modules/common/records/errors";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { privacyAccess } from "~/modules/organization/lib/privacy";

import { contacts } from "../lib/api";
import {
  ContactAppointments,
  ContactConversations,
  ContactLeads,
} from "./contact-activity";
import { ContactDetailsPanel } from "./contact-details-panel";
import { ContactDuplicates } from "./contact-duplicates";
import { BackToContacts, useContactHeader } from "./contact-header";
import {
  CONTACT_GRID,
  CONTACT_MAIN,
  CONTACT_PANEL,
  CONTACT_PANEL_END,
} from "./contact-layout";
import { ContactMemory } from "./contact-memory";
import { ContactNotes } from "./contact-notes";
import { ContactSideParts, hasSideParts } from "./contact-side-parts";
import { ContactSkeleton } from "./contact-skeleton";

import type { ContactDetail } from "../lib/types";

export function ContactView({ contactId }: { contactId: string }) {
  const { activeOrganization, activeMember, isMemberLoading } =
    useActiveOrganization();
  if (!activeOrganization) return <ContactSkeleton />;
  return (
    <ContactPage
      // Another contact starts afresh: nothing typed moves over to them.
      key={contactId}
      contactId={contactId}
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      isRoleLoading={isMemberLoading}
      userId={activeMember?.userId}
      isAdmin={canUseNav("admin", toNavRole(activeMember?.role))}
      canErase={privacyAccess(activeMember?.role).canEraseContact}
    />
  );
}

interface ContactPageProps {
  contactId: string;
  organizationId: string;
  organizationSlug: string;
  /** Who may merge, forget, erase and delete notes is not known yet. */
  isRoleLoading: boolean;
  userId: string | undefined;
  isAdmin: boolean;
  canErase: boolean;
}

function ContactPage(props: ContactPageProps) {
  const { contactId, organizationId, organizationSlug, isRoleLoading } = props;
  const { t } = useTranslation("dashboard");
  const query = useQuery(contacts.queries.detail(organizationId, contactId));
  // Asked for together with the contact, so that its line does not push the
  // page down a moment later. One that fails is not waited for.
  const duplicates = useQuery(
    contacts.queries.duplicates(organizationId, contactId),
  );
  const isLooking = duplicates.isPending && duplicates.failureCount === 0;
  const listHref =
    pathsConfig.dashboard.organization(organizationSlug).contacts.index;

  if (query.error instanceof RecordsApiError && query.error.status === 404) {
    return (
      <EmptyState
        icon={<Icons.UserRound />}
        title={t("contacts.detail.notFound")}
        description={t("contacts.detail.notFoundDescription")}
        className="w-full"
      >
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={listHref} />}
        >
          {t("contacts.detail.back")}
        </Button>
      </EmptyState>
    );
  }
  // A refresh that failed leaves the page, and what is being typed, in place.
  if (query.isError && !query.data) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-6">
        <BackToContacts href={listHref} />
        <ErrorRetry
          title={t("contacts.detail.error")}
          description={t(
            errorKeyOf(query.error) === "errorForbidden"
              ? "records.errorForbidden"
              : "loadError.fix",
          )}
          retryLabel={t("records.retry")}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }
  if (!query.data || isRoleLoading || isLooking) return <ContactSkeleton />;
  return <Contact {...props} detail={query.data} />;
}

function Contact({
  contactId,
  organizationId,
  organizationSlug,
  userId,
  isAdmin,
  canErase,
  detail,
}: ContactPageProps & { detail: ContactDetail }) {
  const router = useLocaleRouter();
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const [latest] = detail.conversations;
  const hasSides = hasSideParts(detail);

  const handleErased = () => {
    router.replace(paths.contacts.index);
    // Not this page's own contact: asking for it again says "not found" while
    // the list is still on its way.
    void queryClient.invalidateQueries({
      queryKey: contacts.key(organizationId),
      refetchType: "inactive",
    });
  };
  const header = useContactHeader({
    organizationId,
    detail,
    conversationHref: latest && paths.inbox.conversation(latest.id),
    isEditing,
    canErase,
    onErased: handleErased,
  });

  return (
    <div className="flex w-full min-w-0 grow flex-col gap-6">
      <UnsavedChanges>
        <BackToContacts href={paths.contacts.index} />
        <PageHeader {...header} />
        <ContactDuplicates
          organizationId={organizationId}
          contactId={contactId}
          contact={detail}
          isAdmin={isAdmin}
          hrefFor={paths.contacts.contact}
        />
        <div className={cn(CONTACT_GRID, "grow")}>
          <ContactDetailsPanel
            organizationId={organizationId}
            detail={detail}
            isEditing={isEditing}
            onEditingChange={setIsEditing}
            className={cn(CONTACT_PANEL, !hasSides && "lg:rounded-b-xl")}
          />
          <div className={CONTACT_MAIN}>
            <ContactConversations
              detail={detail}
              hrefFor={paths.inbox.conversation}
            />
            <ContactNotes
              organizationId={organizationId}
              detail={detail}
              userId={userId}
              isAdmin={isAdmin}
            />
            <ContactLeads
              detail={detail}
              hrefFor={(leadId) => `${paths.leads}?lead=${leadId}`}
            />
            <ContactAppointments
              detail={detail}
              hrefFor={(id) => `${paths.appointments}?appointment=${id}`}
            />
            <ContactMemory
              organizationId={organizationId}
              detail={detail}
              isAdmin={isAdmin}
            />
          </div>
          {hasSides ? (
            <ContactSideParts detail={detail} className={CONTACT_PANEL_END} />
          ) : null}
        </div>
      </UnsavedChanges>
    </div>
  );
}
