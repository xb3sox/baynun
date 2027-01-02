"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { ChipsInput } from "@workspace/ui-web/chips-input";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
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

import { useApiErrorText } from "../../hooks/use-api-error-text";
import { createSecret, replaceSecret, secretsKey } from "../lib/actions-api";
import { MAX_SECRET_HOSTS, normalizeSecretHost } from "../lib/secret-hosts";

import type { VaultSecret } from "../lib/actions-api";

const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const ID = "key";

interface KeyDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly orgId: string;
  readonly secrets: VaultSecret[];
  /** Gets a new value; without it the dialog adds a key. */
  readonly replacing?: VaultSecret | null;
  /** The host the action calls, so a new key works there at once. */
  readonly host?: string;
  readonly onAdded?: (name: string) => void;
}

/**
 * Adds a key, or gives one a new value. The value goes straight to the
 * encrypted vault and is never read back.
 */
export function KeyDialog({
  open,
  onClose,
  orgId,
  secrets,
  replacing,
  host,
  onAdded,
}: KeyDialogProps) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [hosts, setHosts] = useState<string[]>(host ? [host] : []);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [isHostRefused, setIsHostRefused] = useState(false);

  const isTaken = secrets.some((secret) => secret.name === name.trim());
  const hasNameError =
    !replacing && (!SECRET_NAME.test(name.trim()) || isTaken);
  const hasValueError = value.length < 8 || /[\r\n\0]/.test(value);

  const save = useMutation({
    mutationFn: async () => {
      if (replacing) await replaceSecret(orgId, replacing.id, value);
      else await createSecret(orgId, name.trim(), value, hosts);
    },
    onSuccess: async () => {
      toast.add({
        title: t(
          replacing
            ? "agents.actions.secrets.replaced"
            : "agents.actions.secrets.added",
        ),
        type: "success",
      });
      await queryClient.invalidateQueries({ queryKey: secretsKey(orgId) });
      if (!replacing) onAdded?.(name.trim());
      onClose();
    },
    // Shown translated below; skips the default raw-message toast.
    onError: () => undefined,
  });

  const close = (next: boolean) => {
    if (!next && !save.isPending) onClose();
  };

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: close }}
      drawer={{ onOpenChange: close }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {replacing
              ? t("agents.actions.secrets.replaceTitle", {
                  name: replacing.name,
                })
              : t("agents.actions.secrets.add")}
          </ModalTitle>
          <ModalDescription>
            {t(
              replacing
                ? "agents.actions.secrets.replaceDescription"
                : "agents.actions.secrets.description",
            )}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form
            id={`${ID}-form`}
            method="post"
            noValidate
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              // The dialog may sit inside the action's own form.
              event.stopPropagation();
              setHasSubmitted(true);
              if (hasNameError || hasValueError || isHostRefused) return;
              if (!save.isPending) save.mutate();
            }}
          >
            {replacing ? null : (
              <Field data-invalid={hasSubmitted && hasNameError}>
                <FieldLabel htmlFor={`${ID}-name`}>
                  {t("agents.actions.secrets.nameLabel")}
                </FieldLabel>
                <Input
                  id={`${ID}-name`}
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={name}
                  placeholder="CRM_API_KEY"
                  aria-invalid={hasSubmitted && hasNameError}
                  onChange={(event) =>
                    setName(event.target.value.toUpperCase())
                  }
                />
                {hasSubmitted && hasNameError ? (
                  <FieldError>
                    {t(
                      isTaken
                        ? "agents.actions.secrets.nameTaken"
                        : "agents.actions.secrets.nameError",
                    )}
                  </FieldError>
                ) : null}
              </Field>
            )}
            <Field data-invalid={hasSubmitted && hasValueError}>
              <FieldLabel htmlFor={`${ID}-value`}>
                {t(
                  replacing
                    ? "agents.actions.secrets.newValue"
                    : "agents.actions.secrets.valueLabel",
                )}
              </FieldLabel>
              <Input
                id={`${ID}-value`}
                type="password"
                dir="ltr"
                autoComplete="off"
                value={value}
                aria-invalid={hasSubmitted && hasValueError}
                onChange={(event) => setValue(event.target.value)}
              />
              {hasSubmitted && hasValueError ? (
                <FieldError>
                  {t("agents.actions.secrets.valueError")}
                </FieldError>
              ) : null}
            </Field>
            {replacing ? null : (
              <Field
                data-invalid={isHostRefused}
                onInput={() => setIsHostRefused(false)}
              >
                <FieldLabel htmlFor={`${ID}-hosts`}>
                  {t("agents.actions.secrets.hostsLabel")}
                </FieldLabel>
                <ChipsInput
                  id={`${ID}-hosts`}
                  value={hosts}
                  itemDir="ltr"
                  inputMode="url"
                  maxItems={MAX_SECRET_HOSTS}
                  placeholder={t("agents.actions.secrets.hostsPlaceholder")}
                  parse={(text) => {
                    const parsed = normalizeSecretHost(text);
                    setIsHostRefused(!parsed);
                    return parsed;
                  }}
                  removeLabel={(item) =>
                    t("common:ui.removeItem", { label: item })
                  }
                  isInvalid={isHostRefused}
                  describedBy={`${ID}-hosts-hint`}
                  onChange={setHosts}
                />
                {isHostRefused ? (
                  <FieldError id={`${ID}-hosts-hint`}>
                    {t("agents.actions.secrets.hostsError")}
                  </FieldError>
                ) : (
                  <FieldDescription id={`${ID}-hosts-hint`}>
                    {t("agents.actions.secrets.hostsHint")}
                  </FieldDescription>
                )}
              </Field>
            )}
            {save.error ? (
              <p role="alert" className="text-destructive text-sm">
                {errorText(save.error)}
              </p>
            ) : null}
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button type="button" variant="outline" disabled={save.isPending}>
                {t("common:cancel")}
              </Button>
            }
          />
          <Button
            type="submit"
            form={`${ID}-form`}
            disabled={save.isPending}
            focusableWhenDisabled
          >
            {save.isPending ? <Spinner aria-hidden /> : null}
            {t(
              replacing
                ? "agents.actions.secrets.replace"
                : "agents.actions.secrets.save",
            )}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
