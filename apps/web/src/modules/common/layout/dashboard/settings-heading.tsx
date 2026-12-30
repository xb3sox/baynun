import { PageHeader } from "./page-header";

interface SettingsHeadingProps {
  readonly title: string;
  readonly description?: React.ReactNode;
  /** The page's actions at the inline end, e.g. "Invite members". */
  readonly actions?: React.ReactNode;
}

/** The title of a settings page: the shared page header, first in the frame. */
export function SettingsHeading({
  title,
  description,
  actions,
}: SettingsHeadingProps) {
  return (
    <PageHeader
      className="w-full min-w-0"
      title={title}
      description={description}
      actions={actions}
    />
  );
}
