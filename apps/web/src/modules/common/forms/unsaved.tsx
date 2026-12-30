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
  /** Resolves to false (or throws) when it could not save. */
  readonly save: () => Promise<boolean | void> | boolean | void;
  readonly reset: () => void;
}

interface UnsavedContextValue {
  readonly setDirty: (id: string, isDirty: boolean) => void;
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
  const [dirty, setDirtyIds] = useState<readonly string[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  const setDirty = useCallback((id: string, isDirty: boolean) => {
    setDirtyIds((ids) => {
      if (ids.includes(id) === isDirty) return ids;
      return isDirty ? [...ids, id] : ids.filter((other) => other !== id);
    });
  }, []);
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
        message={t("ui.unsaved")}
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
    setDirty(id, section.isDirty);
  }, [id, section.isDirty, setDirty]);
  useEffect(() => {
    const registered = sections.current;
    return () => {
      registered.delete(id);
      setDirty(id, false);
    };
  }, [id, sections, setDirty]);
}
