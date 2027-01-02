"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { getAllRolesAtOrBelow } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { OptionRows } from "@workspace/ui-web/option-rows";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { isolate } from "~/modules/common/records/format";
import { TypedConfirmDialog } from "~/modules/common/typed-confirm/typed-confirm-dialog";
import { inbox } from "~/modules/inbox/lib/api";
import { organization } from "~/modules/organization/lib/api";

import { authErrorMessage } from "../lib/auth-error";
import { focusList } from "../lib/focus-list";

import type { MemberAccess } from "../lib/use-member-access";
import type { Member, MemberRole } from "@workspace/auth";

export type MemberDialog = "role" | "remove" | "leave";

/** The windows a member's "..." opens. One set for the list, one at a time. */
export function MemberDialogs({
  member,
  isMe,
  access,
  open,
  onClose,
}: {
  member: Member;
  isMe: boolean;
  access: MemberAccess;
  open: MemberDialog | null;
  onClose: () => void;
}) {
  const props = { member, onClose };
  return (
    <>
      <RoleDialog
        {...props}
        isMe={isMe}
        viewerRole={access.role}
        open={open === "role"}
      />
      <RemoveDialog {...props} open={open === "remove"} />
      <LeaveDialog
        {...props}
        organizationName={access.organizationName ?? ""}
        open={open === "leave"}
      />
    </>
  );
}

interface DialogProps {
  readonly member: Member;
  readonly open: boolean;
  readonly onClose: () => void;
}

/** What each role may do stands beside it, so nobody has to guess. */
function RoleDialog({
  member,
  isMe,
  viewerRole,
  open,
  onClose,
}: DialogProps & {
  readonly isMe: boolean;
  readonly viewerRole: MemberRole | undefined;
}) {
  const { t } = useTranslation(["common", "organization"]);
  const router = useRouter();
  const queryClient = useQueryClient();
  const formId = useId();
  const [role, setRole] = useState<MemberRole>(member.role);
  const update = useMutation({
    ...organization.mutations.members.updateRole,
    // Said in the window, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        organization.queries.members.getAll({ id: member.organizationId }),
      );
      if (isMe) {
        // What this person sees of the workspace changes with their own role.
        await queryClient.invalidateQueries({
          queryKey: organization.queries.members.getByUserId({
            organizationId: member.organizationId,
            userId: member.userId,
          }).queryKey,
        });
        router.refresh();
      }
      toast.add({
        title: t("organization:members.update.role.success"),
        type: "success",
      });
      onClose();
    },
  });

  const handleOpenChange = (next: boolean) => {
    if (next || update.isPending) return;
    setRole(member.role);
    update.reset();
    onClose();
  };

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {t("organization:members.update.role.title", {
              name: isolate(member.user.name),
            })}
          </ModalTitle>
        </ModalHeader>
        <ModalBody>
          <form
            id={formId}
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (update.isPending) return;
              if (role === member.role) return onClose();
              update.mutate({
                memberId: member.id,
                role,
                organizationId: member.organizationId,
              });
            }}
          >
            <OptionRows
              label={t("role")}
              value={role}
              onChange={setRole}
              disabled={update.isPending}
              options={(viewerRole ? getAllRolesAtOrBelow(viewerRole) : []).map(
                (value) => ({
                  value,
                  label: t(value),
                  description: t(`organization:roleSummary.${value}`),
                }),
              )}
            />
            {update.error ? (
              <p role="alert" className="text-destructive text-sm">
                {authErrorMessage(update.error) ??
                  t("organization:settings.saveError")}
              </p>
            ) : null}
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button
                type="button"
                variant="outline"
                disabled={update.isPending}
              >
                {t("cancel")}
              </Button>
            }
          />
          <Button
            type="submit"
            form={formId}
            disabled={update.isPending || role === member.role}
          >
            {update.isPending ? <Spinner /> : null}
            {t("organization:members.update.role.cta")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function RemoveDialog({ member, open, onClose }: DialogProps) {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const remove = useMutation({
    ...organization.mutations.members.remove,
    onError: () => undefined,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries(
          organization.queries.members.getAll({ id: member.organizationId }),
        ),
        // They are gone from the teams and the inbox too.
        queryClient.invalidateQueries({
          queryKey: inbox.key(member.organizationId),
        }),
      ]);
      toast.add({
        title: t("organization:members.remove.success"),
        type: "success",
      });
      onClose();
      focusList();
    },
  });

  return (
    <TypedConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        remove.reset();
        onClose();
      }}
      title={t("organization:members.remove.title", {
        name: isolate(member.user.name),
      })}
      description={t("organization:members.remove.description")}
      phrase={member.user.email}
      confirmLabel={t("common:remove")}
      pending={remove.isPending}
      error={
        remove.error
          ? (authErrorMessage(remove.error) ??
            t("organization:settings.saveError"))
          : null
      }
      onConfirm={() =>
        remove.mutate({
          memberIdOrEmail: member.id,
          organizationId: member.organizationId,
        })
      }
    />
  );
}

function LeaveDialog({
  member,
  organizationName,
  open,
  onClose,
}: DialogProps & { readonly organizationName: string }) {
  const { t } = useTranslation(["common", "organization"]);
  const router = useLocaleRouter();
  const { refetch } = authClient.useListOrganizations();
  const leave = useMutation({
    ...organization.mutations.leave,
    onError: () => undefined,
    onSuccess: () => {
      void refetch();
      router.replace(pathsConfig.dashboard.user.index);
      toast.add({ title: t("organization:leave.success"), type: "success" });
    },
  });

  return (
    <TypedConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        leave.reset();
        onClose();
      }}
      title={t("organization:leave.title")}
      description={t("organization:leave.disclaimer")}
      phrase={organizationName}
      confirmLabel={t("common:leave")}
      pending={leave.isPending}
      error={
        leave.error
          ? (authErrorMessage(leave.error) ??
            t("organization:settings.saveError"))
          : null
      }
      onConfirm={() => leave.mutate({ organizationId: member.organizationId })}
    />
  );
}
