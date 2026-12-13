"use client";

import { domAnimation, LazyMotion, m } from "motion/react";

import type { ReactNode } from "react";

/** Enter on tab change (#279): short, no bounce, the app's ease. */
const ENTER = { duration: 0.28, ease: [0.2, 0, 0, 1] } as const;

/**
 * The feature tabs' entrance (#279), in its own chunk: FeatureTabs imports
 * it only once the tabs are about to be used, so motion stays out of the
 * landing's first load. `animate` false renders the final state.
 */
export const TabEnter = ({
  animate,
  children,
}: {
  animate: boolean;
  children: ReactNode;
}) => (
  <LazyMotion features={domAnimation} strict>
    <m.div
      initial={animate ? { opacity: 0, y: 12 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={ENTER}
    >
      {children}
    </m.div>
  </LazyMotion>
);
