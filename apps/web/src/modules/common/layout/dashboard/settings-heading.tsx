import { PageHeader } from "./page-header";
import { SettingsTabsSlot } from "./settings-tabs";

interface SettingsHeadingProps {
  readonly title: string;
  readonly description?: React.ReactNode;
  /** The page's actions at the inline end, e.g. "Invite members". */
  readonly actions?: React.ReactNode;
}

/**
 * Settings pages use the shared page header (#287): the title first, then the
 * settings section tabs from the layout below it (#292).
 */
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
    >
      <SettingsTabsSlot />
    </PageHeader>
  );
}
