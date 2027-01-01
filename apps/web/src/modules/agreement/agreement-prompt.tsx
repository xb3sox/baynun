"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";
import { Button } from "@workspace/ui-web/button";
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

import { user } from "~/modules/user/lib/api";

import { AgreementCheckbox } from "./agreement-checkbox";

/**
 * Asks a workspace owner who has not accepted the current version (#1031).
 * It can be closed and comes back on the next page load: nobody is locked out.
 */
export const AgreementPrompt = ({ userId }: { userId: string }) => {
  const { t } = useTranslation("organization");
  const [isClosed, setIsClosed] = useState(false);
  const { data } = useQuery({
    ...user.queries.agreement(userId),
    enabled: CURRENT_AGREEMENT !== null,
  });
  const queryClient = useQueryClient();
  const accept = useMutation({
    ...user.mutations.acceptAgreement,
    onSuccess: (data) =>
      queryClient.setQueryData(user.queries.agreement(userId).queryKey, data),
  });

  if (!CURRENT_AGREEMENT || data?.accepted !== false) return null;
  const { version } = CURRENT_AGREEMENT;
  const onOpenChange = (open: boolean) => setIsClosed(!open);

  return (
    <Modal open={!isClosed} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      <ModalContent>
        <ModalHeader className="max-md:items-start max-md:text-start">
          <ModalTitle>{t("agreement.title")}</ModalTitle>
          <ModalDescription>{t("agreement.description")}</ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form
            id="agreement-prompt-form"
            onSubmit={(event) => {
              event.preventDefault();
              accept.mutate(version);
            }}
          >
            <AgreementCheckbox id="agreement-prompt" />
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button variant="outline" type="button">
                {t("agreement.later")}
              </Button>
            }
          />
          <Button
            type="submit"
            form="agreement-prompt-form"
            disabled={accept.isPending}
          >
            {t("agreement.cta")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
