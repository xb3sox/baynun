"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { updateOrganizationSchema } from "@workspace/auth";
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
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { errorMessage } from "~/modules/admin/users/table/error-message";
import { Panel } from "~/modules/admin/users/table/record";
import { formatDate } from "~/modules/common/records/format";

interface OrganizationDetailsProps {
  readonly id: string;
}

export const OrganizationDetails = ({ id }: OrganizationDetailsProps) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const { data: organization } = useQuery(
    admin.queries.organizations.get({ id }),
  );
  const [isEditing, setIsEditing] = useState(false);

  if (!organization) return null;

  return (
    <>
      <Panel
        title={t("admin:users.user.details.title")}
        action={
          <Button variant="outline" onClick={() => setIsEditing(true)}>
            {t("common:edit")}
          </Button>
        }
      >
        <DetailList>
          <DetailRow label={t("common:name")}>
            <bdi>{organization.name}</bdi>
          </DetailRow>
          <DetailRow label={t("common:slug")}>
            <bdi dir="ltr">/{organization.slug}</bdi>
          </DetailRow>
          <DetailRow label={t("common:createdAt")}>
            {formatDate(organization.createdAt, i18n.language)}
          </DetailRow>
        </DetailList>
      </Panel>
      {isEditing && (
        <EditOrganization
          organization={{
            id,
            name: organization.name,
            slug: organization.slug ?? "",
          }}
          onClose={() => setIsEditing(false)}
        />
      )}
    </>
  );
};

/** Nothing is saved before "Save". */
function EditOrganization({
  organization,
  onClose,
}: {
  organization: { id: string; name: string; slug: string };
  onClose: () => void;
}) {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const formId = useId();
  const [name, setName] = useState(organization.name);
  const [slug, setSlug] = useState(organization.slug);
  const [invalid, setInvalid] = useState<string | null>(null);

  const update = useMutation({
    ...admin.mutations.organizations.update,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        admin.queries.organizations.get({ id: organization.id }),
      );
      toast.add({
        title: t(
          "admin:organizations.organization.details.name.update.success",
        ),
        type: "success",
      });
      onClose();
    },
  });

  const handleOpenChange = (open: boolean) => {
    if (!open && !update.isPending) onClose();
  };
  const failure =
    invalid ?? errorMessage(update.error, t("common:error.general"));

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (update.isPending) return;
    const data = {
      ...(name !== organization.name && { name }),
      ...(slug !== organization.slug && { slug }),
    };
    if (Object.keys(data).length === 0) return onClose();
    const parsed = updateOrganizationSchema.partial().safeParse(data);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message ?? t("common:error.general"));
      return;
    }
    setInvalid(null);
    update.mutate({ id: organization.id, ...data });
  };

  return (
    <Modal
      open
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader className="max-md:items-start max-md:text-start">
          <ModalTitle>
            {t("admin:organizations.organization.edit.title")}
          </ModalTitle>
          <ModalDescription>
            {t("admin:organizations.organization.edit.description")}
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
              <FieldLabel htmlFor={`${formId}-slug`}>
                {t("common:slug")}
              </FieldLabel>
              <Input
                id={`${formId}-slug`}
                dir="ltr"
                autoCapitalize="off"
                spellCheck={false}
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
              />
              <FieldDescription>
                {t("admin:organizations.organization.edit.slugHelp")}
              </FieldDescription>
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
            {t("common:save")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
