"use client";

import { useEffect, useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { RowMenu } from "~/modules/common/records/row-menu";

/** The form for a new one, where the others go by their row's id. */
export const NEW = "new";

interface ManageItem {
  readonly id: string;
}

export interface ManageFormProps<T> {
  /** The one being changed; none for a new one. */
  item?: T;
  onSaved: () => void;
  /** Missing in an empty list: there is nothing to go back to. */
  onCancel?: () => void;
}

interface ManageListProps<T extends ManageItem> {
  /** Not loaded yet, or not loaded at all, while missing. */
  items: readonly T[] | undefined;
  query: { isError: boolean; refetch: () => unknown };
  errorTitle: string;
  emptyText: string;
  addLabel: string;
  nameOf: (item: T) => string;
  renderItem: (item: T) => React.ReactNode;
  renderForm: (props: ManageFormProps<T>) => React.ReactNode;
  remove: {
    title: (item: T) => string;
    description: string;
    isPending: boolean;
    error: string | null;
    reset: () => void;
    run: (item: T, onDone: () => void) => void;
  };
}

/**
 * The window behind Labels, Statuses and Saved replies: the list first, one
 * form at a time in place, and a question before anything is deleted.
 */
export function ManageListDialog<T extends ManageItem>({
  open,
  onOpenChange,
  title,
  description,
  ...list
}: ManageListProps<T> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
}) {
  const form = useManageForm();
  return (
    <Dialog open={open} {...form.windowProps(onOpenChange)}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-130">
        <div className="shrink-0 ps-6 pe-14 pt-6 pb-3">
          <DialogHeader className="text-start">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
        </div>
        {/* Only the list scrolls. */}
        <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain px-6 pt-1 pb-6">
          <ManageList form={form} {...list} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The one form that is open in a managed list. The focus follows it: into its
 * first field, and back to the button it was opened from.
 */
export function useManageForm() {
  /** For the element around the list, where the focus is looked for. */
  const id = useId();
  const [form, setForm] = useState<{
    editing: string | null;
    focusOn?: string;
  }>({ editing: null });

  useEffect(() => {
    const { focusOn } = form;
    if (!focusOn) return;
    // What closes with its row hands the focus to the page behind, and the
    // window then takes it in the next frame. This comes after both.
    const timer = setTimeout(() =>
      requestAnimationFrame(() =>
        document
          .getElementById(id)
          ?.querySelector<HTMLElement>(focusOn)
          ?.focus(),
      ),
    );
    return () => clearTimeout(timer);
  }, [form, id]);

  const close = () =>
    setForm(({ editing }) => ({
      editing: null,
      focusOn: `[data-manage="${editing}"] button`,
    }));

  return {
    id,
    editing: form.editing,
    open: (editing: string) => setForm({ editing, focusOn: "form input" }),
    close,
    /** After a delete, which takes the row and its button away. */
    removed: () =>
      setForm(({ editing }) => ({
        editing,
        focusOn: `[data-manage="${NEW}"] button, form input`,
      })),
    /** Escape leaves an open form first, then the window. */
    windowProps: (onOpenChange: (open: boolean) => void) => ({
      onOpenChange: (next: boolean, { reason }: { reason: string }) => {
        if (reason === "escape-key" && form.editing !== null) close();
        else onOpenChange(next);
      },
      onOpenChangeComplete: (isOpen: boolean) => {
        if (!isOpen) setForm({ editing: null });
      },
    }),
  };
}

function ManageList<T extends ManageItem>({
  form,
  items,
  query,
  errorTitle,
  emptyText,
  addLabel,
  nameOf,
  renderItem,
  renderForm,
  remove,
}: ManageListProps<T> & { form: ReturnType<typeof useManageForm> }) {
  const { t } = useTranslation(["dashboard", "common"]);
  const [deleting, setDeleting] = useState<T | null>(null);
  const { editing } = form;

  if (items === undefined) {
    if (query.isError) {
      return (
        <ErrorRetry
          title={errorTitle}
          description={t("loadError.fix")}
          retryLabel={t("inbox.retry")}
          onRetry={() => query.refetch()}
        />
      );
    }
    return (
      <div role="status" aria-label={t("records.loading")}>
        {[40, 28, 52].map((width) => (
          <div key={width} className="flex h-12 items-center">
            <Skeleton className="h-4" style={{ width: `${width}%` }} />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div id={form.id} className="flex flex-col gap-4">
      {items.length === 0 ? (
        <>
          <p className="text-muted-foreground text-sm">{emptyText}</p>
          {renderForm({ onSaved: form.close })}
        </>
      ) : (
        <>
          <ul className="divide-border/70 divide-y">
            {items.map((item) =>
              editing === item.id ? (
                <li key={item.id} className="py-4">
                  {renderForm({
                    item,
                    onSaved: form.close,
                    onCancel: form.close,
                  })}
                </li>
              ) : (
                <li
                  key={item.id}
                  data-manage={item.id}
                  className="flex min-h-12 items-center gap-3 py-1.5"
                >
                  <div className="min-w-0 flex-1">{renderItem(item)}</div>
                  <RowMenu name={nameOf(item)}>
                    <DropdownMenuItem onClick={() => form.open(item.id)}>
                      <Icons.Pencil aria-hidden />
                      {t("common:edit")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => {
                        remove.reset();
                        setDeleting(item);
                      }}
                    >
                      <Icons.Trash aria-hidden />
                      {t("common:delete")}
                    </DropdownMenuItem>
                  </RowMenu>
                </li>
              ),
            )}
          </ul>
          {editing === NEW ? (
            <div className="border-border/70 -mt-4 border-t pt-4">
              {renderForm({ onSaved: form.close, onCancel: form.close })}
            </div>
          ) : editing === null ? (
            <div data-manage={NEW}>
              <Button
                type="button"
                variant="outline"
                onClick={() => form.open(NEW)}
              >
                <Icons.Plus aria-hidden />
                {addLabel}
              </Button>
            </div>
          ) : null}
        </>
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={deleting ? remove.title(deleting) : ""}
        description={remove.description}
        confirmLabel={t("common:delete")}
        destructive
        keepOpen
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (!deleting) return;
          remove.run(deleting, () => {
            setDeleting(null);
            form.removed();
          });
        }}
      />
    </div>
  );
}

/** Save and Cancel under a form in the list. */
export function ManageFormActions({
  submitLabel,
  disabled,
  onCancel,
}: {
  submitLabel: string;
  disabled: boolean;
  onCancel?: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex gap-2">
      <Button type="submit" disabled={disabled}>
        {submitLabel}
      </Button>
      {onCancel ? (
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("inbox.cancel")}
        </Button>
      ) : null}
    </div>
  );
}
