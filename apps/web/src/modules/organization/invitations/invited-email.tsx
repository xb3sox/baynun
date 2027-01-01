/** An address inside a sentence: kept left to right, and allowed to wrap. */
export const InvitedEmail = ({ children }: { children?: React.ReactNode }) => (
  <bdi dir="ltr" className="text-foreground font-medium wrap-anywhere">
    {children}
  </bdi>
);
