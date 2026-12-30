"use client";

import { useState } from "react";

/**
 * A file's short-lived link, kept still. Every refresh of the thread signs a
 * new one; swapping it in would load a picture again and restart a recording
 * that plays. So the first link stays until it fails, then the next fresh one
 * gets one try.
 */
export function useSteadyLink(url: string) {
  const [link, setLink] = useState<{
    src: string;
    state: "first" | "expired" | "second" | "failed";
  }>({ src: url, state: url ? "first" : "expired" });
  if (link.state === "expired" && url && url !== link.src) {
    setLink({ src: url, state: "second" });
  }
  return {
    src: link.src,
    hasFailed: link.state === "expired" || link.state === "failed",
    onError: () =>
      setLink(({ src, state }) => ({
        src,
        state: state === "first" ? "expired" : "failed",
      })),
  };
}
