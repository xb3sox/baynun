interface SettingsFrameProps {
  /** The section list (`SettingsNav`), or its skeleton. */
  readonly nav: React.ReactNode;
  readonly children: React.ReactNode;
}

/**
 * The frame around every settings page: the sections at the side, the page
 * beside them. Where the page itself is narrow (a phone, or a small window
 * with the menu open) the sections open from one line above the title. It
 * measures its own room, not the window's, because the menu can be closed.
 */
export function SettingsFrame({ nav, children }: SettingsFrameProps) {
  return (
    <div className="@container/settings w-full min-w-0">
      <div className="flex flex-col gap-2 @4xl/settings:grid @4xl/settings:grid-cols-[12.5rem_minmax(0,1fr)] @4xl/settings:items-start @4xl/settings:gap-12">
        <div className="min-w-0 @4xl/settings:sticky @4xl/settings:top-[calc(var(--shell-top,0px)+1.5rem)]">
          {nav}
        </div>
        <div className="flex min-w-0 flex-col gap-6">{children}</div>
      </div>
    </div>
  );
}

/**
 * Draws nothing: the sections moved from below the title to the frame. The
 * pages that still place it lose it with their own redesign.
 */
export function SettingsTabsSlot() {
  return null;
}
