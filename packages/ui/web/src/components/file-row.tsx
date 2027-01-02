import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";

import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

interface FileRowProps extends Omit<useRender.ComponentProps<"a">, "children"> {
  readonly name: string;
  /** Size or type, already formatted. */
  readonly detail?: React.ReactNode;
  readonly icon?: React.ReactNode;
}

/** A file in a message. A link when it has an `href`, plain text otherwise. */
function FileRow({
  name,
  detail,
  icon = <Icons.FileText />,
  className,
  render,
  ...props
}: FileRowProps) {
  const isLink = Boolean(props.href ?? render);
  return useRender({
    defaultTagName: isLink ? "a" : "span",
    props: mergeProps<"a">(
      {
        className: cn(
          "border-panel-edge bg-card text-card-foreground inline-flex min-h-11 max-w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-sm",
          isLink &&
            "hover:bg-secondary focus-visible:outline-ring transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid",
          className,
        ),
        children: (
          <>
            <span
              aria-hidden
              className="text-muted-foreground shrink-0 [&_svg]:size-4"
            >
              {icon}
            </span>
            <bdi className="min-w-0 truncate font-medium">{name}</bdi>
            {detail ? (
              <bdi className="text-muted-foreground shrink-0 text-xs">
                {detail}
              </bdi>
            ) : null}
          </>
        ),
      },
      props,
    ),
    render,
    state: { slot: "file-row" },
  });
}

export { FileRow };
export type { FileRowProps };
