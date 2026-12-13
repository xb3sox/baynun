import { Fragment } from "react";

import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import type { ComponentProps, CSSProperties, ReactNode } from "react";

/** Page-width wrapper: 16 px gutters on phones, 24/32 px above. */
export const Container = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    {...props}
    className={cn("mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8", className)}
  />
);

/**
 * Below-the-fold block: the browser skips its layout and paint until it nears
 * the viewport, so the first paint only lays out the hero. The intrinsic size
 * is a placeholder height that the real one replaces once rendered.
 *
 * When the URL targets an element on the page (e.g. /ar#faq), every block
 * renders normally: otherwise the browser scrolls to the fragment using the
 * placeholder heights and lands in the wrong place once the real ones arrive.
 */
export const Deferred = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    {...props}
    className={cn(
      "[contain-intrinsic-size:auto_50rem] [content-visibility:auto] [main:has(:target)_&]:[content-visibility:visible]",
      className,
    )}
  />
);

/**
 * A landing h2 in the display face. Two-tone by default: the lead clause in
 * ink, the continuation in the brand highlight. No eyebrow above it.
 */
export const SectionTitle = ({
  id,
  text,
  size = "lg",
  tone = true,
  className,
}: {
  id: string;
  text: string;
  size?: "md" | "lg" | "xl";
  tone?: boolean;
  className?: string;
}) => (
  <h2
    id={id}
    className={cn(
      "font-heading font-bold tracking-[-0.02em] text-balance",
      size === "md" && "text-2xl leading-tight sm:text-3xl rtl:leading-snug",
      size === "lg" &&
        "text-3xl leading-[1.1] sm:text-4xl lg:text-[2.75rem] rtl:leading-[1.3]",
      size === "xl" &&
        "text-4xl leading-[1.05] sm:text-5xl lg:text-6xl rtl:leading-[1.25]",
      className,
    )}
  >
    {tone ? <TwoTone text={text} /> : text}
  </h2>
);

/**
 * A colour stage (themes/brand.css): a saturated panel with the lattice and
 * grain, only ever behind a product scene. Cards on it keep `bg-card`.
 */
export const Stage = ({
  tone = "indigo",
  className,
  ...props
}: ComponentProps<"div"> & { tone?: "indigo" | "saffron" }) => (
  <div
    {...props}
    className={cn(
      "stage overflow-hidden rounded-2xl",
      tone === "saffron" && "stage-saffron",
      className,
    )}
  />
);

/** Small label above a heading. Not used on the landing (#271). */
export const Eyebrow = ({ className, ...props }: ComponentProps<"p">) => (
  <p
    {...props}
    className={cn("text-primary text-sm font-semibold", className)}
  />
);

/**
 * A static product mock: a card surface with the app's own border, radius and
 * elevation. `label` names it for assistive tech; the content stays readable
 * text so screen readers get the example, not a picture of it.
 */
export const MockFrame = ({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) => (
  <div
    role="group"
    aria-label={label}
    className={cn(
      "bg-card text-card-foreground overflow-hidden rounded-xl border shadow-lg",
      className,
    )}
  >
    {children}
  </div>
);

/** The citation chip the agent shows under an answer. */
export const SourceChip = ({
  label,
  name,
  className,
}: {
  label: string;
  name: string;
  className?: string;
}) => (
  <span
    className={cn(
      "bg-card text-muted-foreground inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs",
      className,
    )}
  >
    <Icons.BookOpen aria-hidden className="text-info size-3.5 shrink-0" />
    <span>
      {label}
      {": "}
      <span className="text-foreground font-medium">{name}</span>
    </span>
  </span>
);

/** "Illustrative example" marker for every mock that shows sample data. */
export const ExampleTag = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => (
  <span
    className={cn(
      "bg-secondary text-secondary-foreground inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
      className,
    )}
  >
    <Icons.Info aria-hidden className="size-3.5 shrink-0" />
    {children}
  </span>
);

/**
 * Text split into word spans carrying their index (--i) for the CSS
 * stagger. Words only, never letters (Arabic letters join); the spaces stay
 * as text so the accessible name and copy/paste are unchanged.
 */
export const Words = ({
  text,
  offset = 0,
}: {
  text: string;
  offset?: number;
}) => {
  const words = text.split(" ");
  return words.map((word, index) => (
    <Fragment key={`${index}-${word}`}>
      <span style={{ "--i": index + offset } as CSSProperties}>{word}</span>
      {index < words.length - 1 ? " " : null}
    </Fragment>
  ));
};

/**
 * Splits a headline after its first clause ("،", "," or ".") into a lead in
 * ink and a continuation in the brand highlight. Same text, one sentence.
 */
export const splitHeadline = (text: string): [string, string] => {
  const match = /[،,.]\s/.exec(text);
  if (!match) return [text, ""];
  const cut = match.index + 1;
  return [text.slice(0, cut), text.slice(cut).trimStart()];
};

export const TwoTone = ({
  text,
  animate = false,
  accent = "highlight",
}: {
  text: string;
  animate?: boolean;
  /** `saffron`: a saffron underline bar, text keeps its colour (the hero's one accent, #278). */
  accent?: "highlight" | "saffron";
}) => {
  const [lead, rest] = splitHeadline(text);
  const leadCount = lead.split(" ").length;
  return (
    <>
      <span className={cn(animate && "word-rise")}>
        {animate ? <Words text={lead} /> : lead}
      </span>
      {rest ? (
        <>
          {" "}
          <span
            className={cn(
              accent === "saffron"
                ? "bg-[linear-gradient(var(--stage-saffron),var(--stage-saffron))] box-decoration-clone bg-[length:100%_0.16em] bg-bottom bg-no-repeat"
                : "text-(--brand-highlight)",
              animate && "word-rise",
            )}
          >
            {animate ? <Words text={rest} offset={leadCount} /> : rest}
          </span>
        </>
      ) : null}
    </>
  );
};
