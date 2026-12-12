"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

import { Skeleton } from "@workspace/ui-web/skeleton";

import type { WaitlistFormProps } from "./waitlist-form";

/** Loaded on its own: the form, its schema and form libraries stay out of the home route's JS. */
const WaitlistForm = dynamic(
  () => import("./waitlist-form").then((mod) => mod.WaitlistForm),
  { ssr: false, loading: () => <FormSkeleton /> },
);

/** Margin before the section scrolls into view at which the form starts loading. */
const LOAD_MARGIN = "600px";

/**
 * The waitlist form (issue #582), fetched only when its section nears the
 * viewport (perf budget, issue #97).
 */
export function LazyWaitlistForm(props: WaitlistFormProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [isNear, setIsNear] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || isNear) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: LOAD_MARGIN },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isNear]);

  return (
    <div ref={ref} className="min-h-[30rem] w-full">
      {isNear ? <WaitlistForm {...props} /> : <FormSkeleton />}
    </div>
  );
}

function FormSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-5">
      {[0, 1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-16 w-full" />
      ))}
      <Skeleton className="h-11 w-full" />
    </div>
  );
}
