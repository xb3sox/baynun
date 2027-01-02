"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { updateUserSchema, UserRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { OptionRows } from "@workspace/ui-web/option-rows";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { authClient } from "~/lib/auth/client";
import { admin } from "~/modules/admin/lib/api";
import { formatDate, formatDateTime } from "~/modules/common/records/format";

import { errorMessage } from "../table/error-message";
import { Panel } from "../table/record";
import { LiftBan } from "./actions/ban";

interface UserDetailsProps {
  readonly id: string;
}

export const UserDetails = ({ id }: UserDetailsProps) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const { data: user } = useQuery(admin.queries.users.get({ id }));
  const session = authClient.useSession();
  const [dialog, setDialog] = useState<"edit" | "lift" | null>(null);

  if (!user) return null;

  const role = (
    <span className="flex flex-wrap gap-x-2">
      {(user.role ?? UserRole.USER).split(",").map((value) => (
        <span key={value}>
          {value === UserRole.ADMIN || value === UserRole.USER
            ? t(value)
            : value}
        </span>
      ))}
    </span>
  );

  return (
    <>
      {user.banned && (
        <Panel
          title={t("admin:users.user.ban.card")}
          action={
            user.id === session.data?.user.id ? null : (
              <Button variant="outline" onClick={() => setDialog("lift")}>
                {t("admin:users.user.unban.action")}
              </Button>
            )
          }
        >
          <DetailList>
            <DetailRow label={t("admin:users.user.ban.until")}>
              {user.banExpires
                ? formatDateTime(user.banExpires, i18n.language)
                : t("common:never")}
            </DetailRow>
            {user.banReason && (
              <DetailRow label={t("common:reason")}>
                <span dir="auto" className="whitespace-pre-line">
                  {user.banReason}
                </span>
              </DetailRow>
            )}
          </DetailList>
        </Panel>
      )}

      <Panel
        title={t("admin:users.user.details.title")}
        action={
          <Button variant="outline" onClick={() => setDialog("edit")}>
            {t("common:edit")}
          </Button>
        }
      >
        <DetailList>
          <DetailRow label={t("common:name")}>
            <bdi>{user.name}</bdi>
          </DetailRow>
          <DetailRow label={t("common:role")}>{role}</DetailRow>
          <DetailRow label={t("admin:users.twoFactor")}>
            {t(
              user.twoFactorEnabled
                ? "admin:users.twoFactorOn"
                : "admin:users.twoFactorOff",
            )}
          </DetailRow>
          <DetailRow label={t("common:createdAt")}>
            {formatDate(user.createdAt, i18n.language)}
          </DetailRow>
          <DetailRow label={t("common:updatedAt")}>
            {formatDate(user.updatedAt, i18n.language)}
          </DetailRow>
        </DetailList>
      </Panel>

      {dialog === "edit" && (
        <EditUser
          user={{
            id: user.id,
            name: user.name,
            role: user.role === UserRole.ADMIN ? UserRole.ADMIN : UserRole.USER,
          }}
          isMe={user.id === session.data?.user.id}
          onClose={() => setDialog(null)}
        />
      )}
      <LiftBan
        user={user}
        open={dialog === "lift"}
        onOpenChange={(open) => setDialog(open ? "lift" : null)}
      />
    </>
  );
};

/** Nothing is saved before "Save". */
function EditUser({
  user,
  isMe,
  onClose,
}: {
  user: { id: string; name: string; role: UserRole };
  isMe: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const formId = useId();
  const [name, setName] = useState(user.name);
  const [role, setRole] = useState<UserRole>(user.role);
  const [invalid, setInvalid] = useState<string | null>(null);

  const update = useMutation({
    ...admin.mutations.users.update,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.users.get({ id: user.id }),
      );
      toast.add({
        title: t("admin:users.user.details.name.update.success"),
        type: "success",
      });
      onClose();
    },
  });

  const handleOpenChange = (open: boolean) => {
    if (!open && !update.isPending) onClose();
  };
  const makesAdmin = role === UserRole.ADMIN && user.role !== UserRole.ADMIN;
  const failure =
    invalid ?? errorMessage(update.error, t("common:error.general"));

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (update.isPending) return;
    const data = {
      ...(name !== user.name && { name }),
      ...(role !== user.role && { role }),
    };
    if (Object.keys(data).length === 0) return onClose();
    const parsed = updateUserSchema.safeParse(data);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message ?? t("common:error.general"));
      return;
    }
    setInvalid(null);
    update.mutate({ userId: user.id, data: parsed.data });
  };

  return (
    <Modal
      open
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader className="max-md:items-start max-md:text-start">
          <ModalTitle>{t("admin:users.user.edit.title")}</ModalTitle>
          <ModalDescription>
            {t("admin:users.user.edit.description")}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form
            id={formId}
            noValidate
            onSubmit={handleSubmit}
            className="flex flex-col gap-4"
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-name`}>
                {t("common:name")}
              </FieldLabel>
              <Input
                id={`${formId}-name`}
                dir="auto"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <span aria-hidden className="text-sm font-medium">
                {t("common:role")}
              </span>
              <OptionRows
                label={t("common:role")}
                value={role}
                onChange={setRole}
                disabled={isMe || update.isPending}
                options={Object.values(UserRole).map((value) => ({
                  value,
                  label: t(value),
                }))}
              />
              {isMe ? (
                <FieldDescription>
                  {t("admin:users.user.edit.ownRole")}
                </FieldDescription>
              ) : null}
              {makesAdmin ? (
                <p role="status" className="text-sm font-medium">
                  {t("admin:users.user.edit.adminWarning")}
                </p>
              ) : null}
            </Field>
            {failure && (
              <p role="alert" className="text-destructive text-sm">
                {failure}
              </p>
            )}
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
                {t("common:cancel")}
              </Button>
            }
          />
          <Button type="submit" form={formId} disabled={update.isPending}>
            {update.isPending && <Spinner />}
            {makesAdmin
              ? t("admin:users.user.edit.makeAdmin")
              : t("common:save")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
