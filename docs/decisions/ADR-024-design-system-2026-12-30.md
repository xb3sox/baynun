# ADR-024: Adopt the 2026-12-30 Design System

## Status

Accepted (2026-12-30). Supersedes the colour, type and shape decisions of [ADR-022](./ADR-022-design-system-2026-12-18.md) and the "Evidence" direction of 2026-12-24. The logo is not covered.

## Context

The owner found the product basic and dated, and asked for a complete redesign of every screen, onboarding included: modern, simple, clear and consistent, built with shadcn/ui parts. Two looks were tried on the real app and compared, blind, with well-known products. The owner chose the lighter one.

## Decision

- **Colour:** white surfaces on a soft cool grey, near-black text, one indigo `#3A34C0` (dark: `#9A97FF`) for the main action and the selected thing. Full values and ratios: `docs/BRAND.md` §4.1.
- **Logo colour** gets its own token, `--brand`, so a palette change or a customer's brand colour never touches it.
- **Type:** Geist replaces Commissioner and Albert Sans. IBM Plex Sans Arabic and Source Code Pro stay.
- **Shape:** corners grow with the surface (8 px controls, 14 px cards) instead of 6 px everywhere. Soft shadows on cards and controls, real ones only on what floats.
- **Kept:** `input` at 3:1 on every surface (#946, #952), 44 px touch targets, the 13 px text floor, the frozen theme id `baynun` (ADR-019).

## Consequences

- Emails, share images and browser chrome read the tokens and follow. The website widget has its own stylesheet and is updated by hand.
- `theme-contrast.test.ts`, `theme-scale.test.ts` and `brand-components.test.tsx` hold the new values.
- Every reference screenshot changes once.
