import { Words } from "./primitives";

import type { CSSProperties, ReactNode } from "react";

/**
 * Chat scene parts shared by the landing scenes (#271): a customer turn and
 * an agent turn, server-rendered in their final state. Under a `ChatStage`
 * the CSS timeline replays them once: message pop-ins, a short "thinking"
 * beat and the answer arriving word by word. Reduced motion keeps the poster.
 */

export const at = (ms: number) => ({ "--at": `${ms}ms` }) as CSSProperties;

export const Customer = ({
  label,
  text,
  ms,
  lang,
  scene,
}: {
  label: string;
  text: string;
  ms: number;
  lang?: string;
  /** Preset keys (space-separated) that keep this turn; see ChatStage. */
  scene?: string;
}) => (
  <li data-at data-scene={scene} style={at(ms)} className="flex justify-end">
    <p className="bg-secondary text-secondary-foreground rounded-bubble bubble-corner-end max-w-[85%] px-3.5 py-2 text-sm">
      <span className="sr-only">{label}: </span>
      <bdi dir="auto" lang={lang}>
        {text}
      </bdi>
    </p>
  </li>
);

export const Agent = ({
  label,
  thinking,
  text,
  ms,
  lang,
  scene,
  children,
}: {
  label: string;
  thinking: string;
  text: string;
  ms: number;
  lang?: string;
  scene?: string;
  children?: ReactNode;
}) => (
  <li
    data-at
    data-scene={scene}
    style={at(ms)}
    className="flex flex-col items-start gap-1.5"
  >
    <div className="bg-ai text-ai-foreground rounded-bubble bubble-corner-start relative max-w-[88%] px-3.5 py-2 text-sm">
      <span className="sr-only">{label}: </span>
      <span
        data-thinking
        aria-hidden
        style={at(ms)}
        className="bg-ai absolute inset-0 flex items-center gap-1 rounded-[inherit] px-3.5"
      >
        <span className="bg-ai-foreground size-1.5 rounded-full" />
        <span className="bg-ai-foreground size-1.5 rounded-full" />
        <span className="bg-ai-foreground size-1.5 rounded-full" />
        <span className="ms-1.5 truncate text-xs">{thinking}</span>
      </span>
      <bdi dir="auto" lang={lang} data-typed style={at(ms + 700)}>
        <Words text={text} />
      </bdi>
    </div>
    {children}
  </li>
);
