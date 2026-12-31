"use client";

import { useEffect, useRef, useState } from "react";

/** A scene starts once this much of it, or half the window, shows it. */
const ENOUGH = 0.4;
const STEPS = Array.from({ length: 13 }, (_, step) => step / 20);

/**
 * A chat that plays once, when most of it is on screen. It is readable from
 * the start; only a scene still out of sight is held back to play later.
 */
export const Scene = ({ children, ...props }: React.ComponentProps<"div">) => {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"shown" | "waiting" | "playing">("shown");

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let isWaiting = false;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!isWaiting) {
            isWaiting = true;
            // Already in sight as the page starts: leave it as it is.
            if (entry.isIntersecting) return observer.disconnect();
            setState("waiting");
          } else if (
            entry.intersectionRatio >= ENOUGH ||
            entry.intersectionRect.height > window.innerHeight / 2
          ) {
            setState("playing");
            observer.disconnect();
          }
        }
      },
      { threshold: STEPS },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div {...props} ref={ref} data-scene={state}>
      {children}
    </div>
  );
};
