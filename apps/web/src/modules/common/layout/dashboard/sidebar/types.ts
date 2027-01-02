/** A live count a nav item can show: today only the Inbox waiting queue. */
export type NavBadge = "inbox";

export interface Item {
  title: string;
  /** Drawn in the menu in place of the title, to cut a long name on its own. */
  display?: React.ReactNode;
  href: string;
  icon: React.ReactNode;
  exact?: boolean;
  /** Live count shown after the title (see `useNavBadge`). */
  badge?: NavBadge;
  menu?: Menu;
  /**
   * Pages reached through the page's own sub-nav (Settings): listed in the
   * command palette, never drilled into in the sidebar.
   */
  pages?: Item[];
}

interface Group {
  label?: string;
  items: Item[];
}

export type Menu = Group[];
