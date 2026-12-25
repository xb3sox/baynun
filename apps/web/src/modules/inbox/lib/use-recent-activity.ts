"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * True from a `touch` until nothing happened for `quietMs`, or until `stop`.
 * A pointer or focus that is only left somewhere is not activity.
 */
export function useRecentActivity(quietMs: number): {
  isActive: boolean;
  touch: () => void;
  stop: () => void;
} {
  const [isActive, setIsActive] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = useCallback(() => {
    clearTimeout(timer.current);
    setIsActive(false);
  }, []);
  const touch = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(stop, quietMs);
    setIsActive(true);
  }, [quietMs, stop]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { isActive, touch, stop };
}
