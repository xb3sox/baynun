"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import { useId, useState } from "react";

import { handle } from "@workspace/api/utils";
import { InvitationStatus } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { authClient } from "~/lib/auth/client";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { organization } from "~/modules/organization/lib/api";
import { user } from "~/modules/user/lib/api";

import { InvitationTerms } from "../invitation-terms";

import type { Invitation } from "@workspace/auth";

const BANNER_TITLE_ID = "pending-invitations-title";

export const UserOrganizationInvitationsBanner = () => {
  const { t } = useTranslation(["organization", "common"]);
  const session = authClient.useSession();
  const userId = session.data?.user.id;

  const { data } = useQuery({
    ...user.queries.invitations.getAll(userId),
    enabled: !!userId,
  });
  const pendingInvitations = data?.filter(
    (invitation) =>
      invitation.status === InvitationStatus.PENDING &&
      dayjs(invitation.expiresAt).isAfter(dayjs()),
  );

  if (!pendingInvitations?.length) {
    return null;
  }

  return (
    <section
      aria-labelledby={BANNER_TITLE_ID}
      className="bg-card flex w-full flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border p-4"
    >
      <Icons.Mail aria-hidden className="text-muted-foreground size-5" />
      <div className="min-w-0 flex-1 text-sm">
        <h2 id={BANNER_TITLE_ID} className="font-medium">
          {t("invitations.user.banner.title", {
            count: pendingInvitations.length,
          })}
        </h2>
        <p className="text-muted-foreground">
          {t("invitations.user.banner.description")}
        </p>
      </div>
      <UserOrganizationInvitationsListModal
        invitations={pendingInvitations}
        render={
          <Button variant="outline">{t("invitations.user.banner.cta")}</Button>
        }
      />
    </section>
  );
};

const UserOrganizationInvitationsListModalItem = ({
  invitation,
  onSuccess,
}: {
  invitation: Invitation;
  onSuccess?: () => void;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const nameId = useId();
  const queryClient = useQueryClient();
  const { refetch } = authClient.useListOrganizations();
  const { data: session } = authClient.useSession();
  const userId = session?.user.id;

  const { data, isLoading } = useQuery({
    queryKey: organization.queries.get({ id: invitation.organizationId })
      .queryKey,
    queryFn: () =>
      handle(api.organizations[":id"].$get)({
        param: { id: invitation.organizationId },
      }),
  });

  const acceptInvitation = useMutation({
    ...organization.mutations.invitations.accept,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        user.queries.invitations.getAll(userId),
      );
      toast.add({
        title: t("organization:invitations.accept.success", {
          organization: data?.organization?.name ?? "",
        }),
        type: "success",
      });
      await refetch();
      onSuccess?.();
    },
  });
  const rejectInvitation = useMutation({
    ...organization.mutations.invitations.reject,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        user.queries.invitations.getAll(userId),
      );
      toast.add({
        title: t("organization:invitations.reject.success", {
          organization: data?.organization?.name ?? "",
        }),
        type: "success",
      });
      onSuccess?.();
    },
  });

  if (isLoading) {
    return (
      <li>
        <Skeleton className="h-16 w-full" />
      </li>
    );
  }

  if (!data?.organization) {
    return null;
  }

  const isBusy = rejectInvitation.isPending || acceptInvitation.isPending;

  return (
    <li className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
      <WorkspaceLogo
        name={data.organization.name}
        logo={data.organization.logo}
      />
      <div className="min-w-0 flex-1 basis-44 text-sm">
        <p id={nameId} className="flex font-medium">
          <bdi className="min-w-0 truncate">{data.organization.name}</bdi>
        </p>
        <InvitationTerms invitation={invitation} />
      </div>
      <div className="flex gap-2 max-sm:w-full max-sm:*:flex-1">
        <Button
          variant="outline"
          size="sm"
          aria-describedby={nameId}
          disabled={isBusy}
          onClick={() =>
            acceptInvitation.mutate({ invitationId: invitation.id })
          }
        >
          {acceptInvitation.isPending ? <Spinner /> : null}
          {t("organization:invitations.invitation.accept")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-describedby={nameId}
          disabled={isBusy}
          onClick={() =>
            rejectInvitation.mutate({ invitationId: invitation.id })
          }
        >
          {rejectInvitation.isPending ? <Spinner /> : null}
          {t("organization:invitations.invitation.decline")}
        </Button>
      </div>
    </li>
  );
};

export const UserOrganizationInvitationsListModal = ({
  render,
  invitations,
}: {
  invitations: Invitation[];
  render: React.ReactElement;
}) => {
  const { t } = useTranslation("organization");
  const [open, setOpen] = useState(false);

  return (
    <Modal
      open={open}
      drawer={{ onOpenChange: setOpen }}
      dialog={{ onOpenChange: setOpen }}
    >
      <ModalTrigger render={render} />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>{t("invitations.user.list.title")}</ModalTitle>
          <ModalDescription>
            {t("invitations.user.list.description")}
          </ModalDescription>
        </ModalHeader>

        <ModalBody className="min-w-0 max-md:pb-6">
          <ul className="divide-border flex flex-col divide-y">
            {invitations.map((invitation) => (
              <UserOrganizationInvitationsListModalItem
                key={invitation.id}
                invitation={invitation}
                {...(invitations.length === 1
                  ? { onSuccess: () => setOpen(false) }
                  : {})}
              />
            ))}
          </ul>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
};
