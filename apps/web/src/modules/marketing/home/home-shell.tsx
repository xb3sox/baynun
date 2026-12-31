"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Marks the page as the home page for the header and footer
 * (`site.module.css`), and says when the opening's own buttons have left the
 * screen: from then on the button in the header is the filled one.
 */
export const HomeShell = ({
  children,
  ...props
}: React.ComponentProps<"div">) => {
  const ref = useRef<HTMLDivElement>(null);
  const [isPast, setIsPast] = useState(false);

  useEffect(() => {
    const buttons = ref.current?.querySelector("[data-acts]");
    if (!buttons) return;
    const observer = new IntersectionObserver(
      ([entry]) => setIsPast(!entry?.isIntersecting),
      { rootMargin: "-64px 0px 0px" },
    );
    observer.observe(buttons);
    return () => observer.disconnect();
  }, []);

  return (
    <div {...props} ref={ref} data-home={isPast ? "past" : "opening"}>
      {children}
    </div>
  );
};
