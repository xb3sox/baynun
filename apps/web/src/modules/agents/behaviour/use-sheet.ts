"use client";

import { useState } from "react";

/**
 * The one sheet a list opens. `key` is new for each opening, so the form
 * inside starts from what is saved, and stays while the sheet slides out.
 */
export function useSheet<Value>() {
  const [state, setState] = useState<{
    key: number;
    isOpen: boolean;
    value: Value | null;
  }>({ key: 0, isOpen: false, value: null });
  return {
    ...state,
    show: (value: Value) =>
      setState(({ key }) => ({ key: key + 1, isOpen: true, value })),
    hide: () => setState((current) => ({ ...current, isOpen: false })),
  };
}
