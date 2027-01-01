import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";

/** The one way out of a page with a single task. `name` is `wordmark`. */
export const HomeLogo = ({ name }: { readonly name: string }) => (
  // On a phone it starts where the task under it does.
  <div className="flex w-full max-w-100 sm:justify-center">
    <TurboLink
      href={pathsConfig.index}
      className="focus-visible:outline-ring flex min-h-11 shrink-0 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <Logo name={name} className="h-8" />
    </TurboLink>
  </div>
);
