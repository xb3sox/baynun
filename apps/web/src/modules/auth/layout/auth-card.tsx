import { FocusCard } from "@workspace/ui-web/focus-card";

interface AuthCardProps {
  /** Came back from a later step: start at the first field. */
  readonly isBack?: boolean;
  /** The one link under the card: to sign in, or to create an account. */
  readonly footer?: React.ReactNode;
  readonly children: React.ReactNode;
}

/** One step of signing in, signing up or accepting an invitation. */
export const AuthCard = ({
  isBack = false,
  footer,
  children,
}: AuthCardProps) => (
  <div
    ref={isBack ? focusFirstField : undefined}
    className="flex w-full max-w-100 flex-col gap-6"
  >
    {/* No box on a phone, whatever the page's colour: the set-up is grey. */}
    <FocusCard className="max-sm:bg-transparent">{children}</FocusCard>
    {footer}
  </div>
);

const focusFirstField = (card: HTMLElement | null) =>
  card?.querySelector<HTMLElement>("input")?.focus();
