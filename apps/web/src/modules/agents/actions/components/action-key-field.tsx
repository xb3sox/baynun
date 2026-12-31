"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import { KeyDialog } from "./key-dialog";

import type { VaultSecret } from "../lib/actions-api";

const NO_KEY = "__none__";
const ADD_KEY = "__add__";
const ID = "action-key";

/** The key an action signs in with; a new one is added without leaving. */
export function ActionKeyField({
  orgId,
  secrets,
  error,
  onRetry,
  value,
  onChange,
  host,
}: {
  orgId: string;
  secrets: VaultSecret[] | undefined;
  error: Error | null;
  onRetry: () => void;
  /** The key's name, or "" for none. */
  value: string;
  onChange: (name: string) => void;
  host: string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const [dialog, setDialog] = useState({ key: 0, isOpen: false });
  // Adding a key also needs the right to change the workspace, like the API.
  const mayAdd = usePermission({
    agent: ["tools"],
    organization: ["update"],
  }).allowed;
  const names = new Set((secrets ?? []).map((secret) => secret.name));
  // A saved key still shows when the list is not here, or lost it.
  if (value) names.add(value);
  const items = [
    { value: NO_KEY, label: t("agents.actions.form.noSecret") },
    ...[...names].map((name) => ({ value: name, label: name })),
    ...(mayAdd
      ? [{ value: ADD_KEY, label: t("agents.actions.form.addSecret") }]
      : []),
  ];

  return (
    <Field>
      <FieldLabel htmlFor={ID}>
        {t("agents.actions.form.secretLabel")}
      </FieldLabel>
      <Select
        items={items}
        value={value || NO_KEY}
        onValueChange={(next) => {
          if (next === ADD_KEY) {
            setDialog(({ key }) => ({ key: key + 1, isOpen: true }));
          } else onChange(!next || next === NO_KEY ? "" : next);
        }}
      >
        <SelectTrigger id={ID} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? (
        <LoadErrorRow
          title={t("agents.actions.secrets.loadError")}
          fix={errorText(error)}
          retryLabel={t("agents.retry")}
          onRetry={onRetry}
        />
      ) : null}
      <KeyDialog
        key={dialog.key}
        open={dialog.isOpen}
        onClose={() => setDialog(({ key }) => ({ key, isOpen: false }))}
        orgId={orgId}
        secrets={secrets ?? []}
        host={host}
        onAdded={onChange}
      />
    </Field>
  );
}
