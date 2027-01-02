import { Icons } from "@workspace/ui-web/icons";

import pageStyles from "~/modules/marketing/layout/page.module.css";

import styles from "./focused.module.css";

interface TaskCardProps {
  readonly title: string;
  readonly description?: string;
  /** What the pressed button, or a broken link, led to. */
  readonly result?: "done" | "invalid" | null;
  readonly children: React.ReactNode;
}

/** The one task of a page that an emailed link opens. */
export const TaskCard = ({
  title,
  description,
  result,
  children,
}: TaskCardProps) => (
  <div className={styles.task}>
    <div>
      {result === "done" && (
        <Icons.Check aria-hidden className={styles.check} />
      )}
      <h1 className={pageStyles.title}>{title}</h1>
      {description && (
        <p className={pageStyles.line} role={result ? "status" : undefined}>
          {description}
        </p>
      )}
    </div>
    {children}
  </div>
);
