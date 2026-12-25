"use client";

import { useCallback } from "react";

/**
 * A ref that keeps an element's height in a CSS variable on `<body>`, for
 * parts of the page that must stay clear of it. Gone with the element.
 */
export function usePublishedHeight(variable: `--${string}`) {
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      const { style } = document.body;
      const publish = () =>
        style.setProperty(variable, `${element.offsetHeight}px`);
      publish();
      const observer = new ResizeObserver(publish);
      observer.observe(element);
      return () => {
        observer.disconnect();
        style.removeProperty(variable);
      };
    },
    [variable],
  );
}
