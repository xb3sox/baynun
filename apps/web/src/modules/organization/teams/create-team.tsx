"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { organization } from "~/modules/organization/lib/api";

import { TEAM_NAME_MAX, useRefreshTeams, useTeamError } from "./lib";

/** Asks for a name. Its people come next, in the new team's own sheet. */
export function CreateTeam({
  organizationId,
  onCreated,
}: {
  organizationId: string;
  onCreated: (teamId: string) => void;
}) {
  const { t } = useTranslation(["organization", "common"]);
  const id = useId();
  const refresh = useRefreshTeams(organizationId);
  const teamError = useTeamError();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [isMissing, setIsMissing] = useState(false);
  const create = useMutation({
    ...organization.mutations.teams.create,
    // Said under the field, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async (team) => {
      await refresh();
      handleOpenChange(false);
      toast.add({ title: t("teams.create.success"), type: "success" });
      onCreated(team.id);
    },
  });
  const error = isMissing
    ? t("teams.create.required")
    : teamError(create.error);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) return;
    setName("");
    setIsMissing(false);
    create.reset();
  }

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalTrigger
        render={
          <Button type="button" variant="outline">
            <Icons.Plus aria-hidden />
            {t("teams.create.submit")}
          </Button>
        }
      />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>{t("teams.create.submit")}</ModalTitle>
        </ModalHeader>
        <ModalBody>
          <form
            id={`${id}-form`}
            onSubmit={(event) => {
              event.preventDefault();
              if (create.isPending) return;
              const trimmed = name.trim();
              if (!trimmed) return setIsMissing(true);
              create.mutate({ name: trimmed, organizationId });
            }}
          >
            <Field data-invalid={!!error}>
              <FieldLabel htmlFor={id}>{t("teams.create.label")}</FieldLabel>
              <Input
                id={id}
                dir="auto"
                value={name}
                maxLength={TEAM_NAME_MAX}
                placeholder={t("teams.create.placeholder")}
                autoComplete="off"
                disabled={create.isPending}
                aria-invalid={!!error}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setIsMissing(false);
                  if (create.isError) create.reset();
                }}
              />
              {error ? (
                <FieldError id={`${id}-error`}>{error}</FieldError>
              ) : null}
            </Field>
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button
                type="button"
                variant="outline"
                disabled={create.isPending}
              >
                {t("common:cancel")}
              </Button>
            }
          />
          <Button type="submit" form={`${id}-form`} disabled={create.isPending}>
            {create.isPending ? <Spinner /> : null}
            {t("teams.create.submit")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
