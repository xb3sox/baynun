/**
 * Page body under the top bar. Full-bleed tools (the inbox, marked with
 * `data-inbox-root`) drop the padding and max width and fill the inset.
 * A page that is only a message (not found, an error) is centred in it.
 */
export const DashboardInset = ({ children }: { children: React.ReactNode }) => {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col items-start gap-6 p-4 has-[[data-inbox-root]]:max-w-none has-[[data-inbox-root]]:gap-0 has-[[data-inbox-root]]:p-0 *:data-[slot=empty-state]:w-full sm:p-6 lg:p-8">
      {children}
    </div>
  );
};
