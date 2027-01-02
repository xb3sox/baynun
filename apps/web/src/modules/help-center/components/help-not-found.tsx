interface HelpNotFoundProps {
  readonly title: string;
  readonly description: string;
  readonly children?: React.ReactNode;
}

/** A customer followed an old link: no way out to Baynun, which they do not know. */
export const HelpNotFound = ({
  title,
  description,
  children,
}: HelpNotFoundProps) => (
  <main
    id="main"
    className="mx-auto flex w-full max-w-100 flex-col items-center px-4 pt-20 pb-10 text-center sm:pt-32"
  >
    <h1 className="text-xl font-semibold text-balance">{title}</h1>
    <p className="text-muted-foreground mt-1.5 text-sm">{description}</p>
    {children ? <div className="mt-6">{children}</div> : null}
  </main>
);
