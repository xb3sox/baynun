"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

import { cn } from "@workspace/ui";
import { Skeleton } from "@workspace/ui-web/skeleton";

import type { WaitlistFormProps } from "./waitlist-form";

/** Loaded on its own: the form, its schema and form libraries stay out of the home route's JS. */
const WaitlistForm = dynamic(
  () => import("./waitlist-form").then((mod) => mod.WaitlistForm),
  { ssr: false, loading: () => <FormSkeleton /> },
);

/** Margin before the section scrolls into view at which the form starts loading. */
const LOAD_MARGIN = "600px";

interface LazyWaitlistFormProps extends Omit<WaitlistFormProps, "onSent"> {
  /** What stands above the form, until the answer takes its place. */
  readonly intro: React.ReactNode;
}

/**
 * The waitlist form (issue #582), fetched only when its section nears the
 * viewport (perf budget, issue #97).
 */
export function LazyWaitlistForm({ intro, ...props }: LazyWaitlistFormProps) {
  const [ref, isNear] = useNear();
  const [isSent, setIsSent] = useState(false);

  return (
    <>
      {!isSent && intro}
      <div ref={ref} className={cn("w-full", !isSent && "min-h-[30rem]")}>
        {isNear ? (
          <WaitlistForm {...props} onSent={() => setIsSent(true)} />
        ) : (
          <FormSkeleton />
        )}
      </div>
    </>
  );
}

const InviteForm = dynamic(
  () => import("./invite-form").then((mod) => mod.InviteForm),
  { ssr: false, loading: () => <InviteSkeleton /> },
);

/** The page keeps the form's own height, so the bars must not add to it. */
const InviteSkeleton = () => (
  <div className="h-0">
    <FormSkeleton />
  </div>
);

/** The same request on the home page, fetched the same way. */
export function LazyInviteForm({ className }: { className?: string }) {
  const [ref, isNear] = useNear();

  return (
    <div ref={ref} className={className}>
      {isNear ? <InviteForm /> : <InviteSkeleton />}
    </div>
  );
}

const useNear = () => {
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

  return [ref, isNear] as const;
};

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
