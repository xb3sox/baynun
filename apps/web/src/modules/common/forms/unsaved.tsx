"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useTranslation } from "@workspace/i18n";
import { SaveBar } from "@workspace/ui-web/save-bar";

import { LeaveGuard } from "./leave-guard";

interface UnsavedSection {
  readonly isDirty: boolean;
  /** What saving does here, in place of "Unsaved changes". */
  readonly message?: string;
  /** Resolves to false (or throws) when it could not save. */
  readonly save: () => Promise<boolean | void> | boolean | void;
  readonly reset: () => void;
}

interface UnsavedContextValue {
  readonly setDirty: (id: string, isDirty: boolean, message?: string) => void;
  readonly sections: React.RefObject<Map<string, UnsavedSection>>;
}

const UnsavedContext = createContext<UnsavedContextValue | null>(null);

/**
 * One Save for a page made of several forms. Each part calls
 * `useUnsavedSection`; the bar shows while any of them changed, saves them in
 * page order, and stops at the first one that fails, which shows its own
 * error. Leaving the page asks first.
 */
export function UnsavedChanges({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation("common");
  const sections = useRef(new Map<string, UnsavedSection>());
  const [dirty, setDirtySections] = useState<
    readonly { readonly id: string; readonly message?: string }[]
  >([]);
  const [isSaving, setIsSaving] = useState(false);

  const setDirty = useCallback(
    (id: string, isDirty: boolean, message?: string) => {
      setDirtySections((current) => {
        const known = current.find((section) => section.id === id);
        if (!!known === isDirty && known?.message === message) return current;
        const others = current.filter((section) => section.id !== id);
        return isDirty ? [...others, { id, message }] : others;
      });
    },
    [],
  );
  const value = useMemo(() => ({ setDirty, sections }), [setDirty]);

  const inOrder = () =>
    Array.from(sections.current.values()).filter(({ isDirty }) => isDirty);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      for (const section of inOrder()) {
        if ((await section.save()) === false) break;
      }
    } catch {
      // The section's own mutation shows the error; the bar stays.
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <UnsavedContext value={value}>
      {children}
      <SaveBar
        isDirty={dirty.length > 0}
        isSaving={isSaving}
        // Two forms can mean two things: then only that they are unsaved.
        message={
          (dirty.length === 1 ? dirty[0]?.message : undefined) ??
          t("ui.unsaved")
        }
        saveLabel={t("ui.saveChanges")}
        discardLabel={t("ui.discard")}
        onSave={() => void handleSave()}
        onDiscard={() => inOrder().forEach(({ reset }) => reset())}
      />
      <LeaveGuard isDirty={dirty.length > 0 || isSaving} />
    </UnsavedContext>
  );
}

/** Registers a form with the page's `UnsavedChanges`. `id` is its own name. */
export function useUnsavedSection(id: string, section: UnsavedSection) {
  const context = useContext(UnsavedContext);
  if (!context) {
    throw new Error("useUnsavedSection needs an UnsavedChanges parent");
  }
  const { setDirty, sections } = context;

  useEffect(() => {
    sections.current.set(id, section);
  });
  useEffect(() => {
    setDirty(
      id,
      section.isDirty,
      section.isDirty ? section.message : undefined,
    );
  }, [id, section.isDirty, section.message, setDirty]);
  useEffect(() => {
    const registered = sections.current;
    return () => {
      registered.delete(id);
      setDirty(id, false);
    };
  }, [id, sections, setDirty]);
}
