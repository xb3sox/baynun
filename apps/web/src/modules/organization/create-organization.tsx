import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";

import { createOrganizationSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalFooter,
  ModalContent,
  ModalHeader,
  ModalDescription,
  ModalTitle,
  ModalClose,
  ModalTrigger,
  ModalBody,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { AgreementCheckbox } from "~/modules/agreement/agreement-checkbox";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import {
  BUSINESS_NAME_COUNT_FROM,
  BUSINESS_NAME_MAX,
} from "~/modules/setup/business-name";
import {
  createWorkspaceOnce,
  newWorkspaceProgress,
} from "~/modules/setup/create-workspace";
import { SetupProblem } from "~/modules/setup/setup-problem";
import { workspaceRequests } from "~/modules/setup/use-create-everything";
import { user } from "~/modules/user/lib/api";

import type { CreateOrganizationPayload } from "@workspace/auth";

const HINT_ID = "create-organization-name-hint";

export const CreateOrganizationModal = ({
  open,
  onOpenChange,
  render,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  render?: React.ReactElement;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const router = useLocaleRouter();

  const form = useForm({
    resolver: standardSchemaResolver(createOrganizationSchema),
    defaultValues: {
      name: "",
    },
  });

  const { data: session, isPending: isSessionPending } =
    authClient.useSession();
  const agreement = useQuery({
    ...user.queries.agreement(session?.user.id),
    enabled: CURRENT_AGREEMENT !== null && !!session,
  });
  // When the check fails, ask again: accepting twice changes nothing.
  const asksAgreement = agreement.isError || agreement.data?.accepted === false;
  const queryClient = useQueryClient();
  const acceptAgreement = useMutation({
    ...user.mutations.acceptAgreement,
    // The form says it, above the button.
    onError: () => undefined,
    // Or the new workspace asks again from the cached answer.
    onSuccess: (data) =>
      queryClient.setQueryData(
        user.queries.agreement(session?.user.id).queryKey,
        data,
      ),
  });

  // What earlier tries did, so trying again never makes a second workspace.
  const progress = useRef(newWorkspaceProgress());
  const isRunning = useRef(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [isCreated, setIsCreated] = useState(false);
  const isBusy = form.formState.isSubmitting || isCreated;

  const createWorkspace = async ({ name }: CreateOrganizationPayload) => {
    if (isRunning.current) return;
    isRunning.current = true;
    setProblem(null);
    try {
      if (CURRENT_AGREEMENT && asksAgreement) {
        await acceptAgreement.mutateAsync(CURRENT_AGREEMENT.version);
      }
      const { slug } = await createWorkspaceOnce(
        workspaceRequests,
        progress.current,
        name,
      );
      // Still busy on purpose: the new workspace takes over.
      setIsCreated(true);
      router.replace(pathsConfig.dashboard.organization(slug).index);
    } catch (error) {
      setProblem(error);
      isRunning.current = false;
    }
  };

  return (
    <Modal open={open} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      {render && <ModalTrigger render={render} />}
      <ModalContent>
        <ModalHeader className="max-md:items-start max-md:text-start">
          <ModalTitle>{t("create.title")}</ModalTitle>
          <ModalDescription>{t("create.description")}</ModalDescription>
        </ModalHeader>

        <ModalBody>
          <form
            id="create-organization-form"
            className="flex flex-col gap-4"
            onSubmit={(event) => void form.handleSubmit(createWorkspace)(event)}
          >
            <Controller
              name="name"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="create-organization-name">
                    {t("create.name")}
                  </FieldLabel>
                  <Input
                    {...field}
                    id="create-organization-name"
                    maxLength={BUSINESS_NAME_MAX}
                    aria-invalid={fieldState.invalid}
                    aria-describedby={HINT_ID}
                    disabled={isBusy}
                    required
                  />
                  {fieldState.invalid ? (
                    <FieldError id={HINT_ID}>
                      {t("organization:name.edit.length")}
                    </FieldError>
                  ) : (
                    <FieldDescription
                      id={HINT_ID}
                      className="flex justify-between gap-3"
                    >
                      {t("organization:name.edit.info")}
                      {field.value.length >= BUSINESS_NAME_COUNT_FROM && (
                        <bdi dir="ltr" className="tabular-nums">
                          {field.value.length}/{BUSINESS_NAME_MAX}
                        </bdi>
                      )}
                    </FieldDescription>
                  )}
                </Field>
              )}
            />
            {asksAgreement && (
              <AgreementCheckbox id="create-organization-agreement" />
            )}
            <SetupProblem error={problem} />
          </form>
        </ModalBody>

        <ModalFooter>
          <ModalClose
            render={
              <Button variant="outline" type="button">
                {t("cancel")}
              </Button>
            }
          />

          <Button
            type="submit"
            form="create-organization-form"
            disabled={isBusy || isSessionPending || agreement.isLoading}
          >
            {isBusy && <Spinner aria-hidden />}
            {t("create.cta")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
