import { localizeHref } from "@workspace/i18n";
import { HELP_SEARCH_MAX_CHARS } from "@workspace/shared/constants";
import { helpCenterPath } from "@workspace/shared/utils";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/ui-web/input-group";

import { getLocale, getTranslation } from "~/lib/i18n";

interface HelpSearchProps {
  readonly workspaceSlug: string;
  readonly query?: string;
  readonly className?: string;
}

/** Works without JavaScript: a plain GET form that opens the index with `?q=`. */
export async function HelpSearch({
  workspaceSlug,
  query,
  className,
}: HelpSearchProps) {
  const locale = await getLocale();
  const { t } = await getTranslation({ locale, ns: "marketing" });

  return (
    <form
      role="search"
      method="get"
      action={localizeHref(helpCenterPath(workspaceSlug), locale)}
      className={cn("flex gap-2", className)}
    >
      <label htmlFor="help-center-search" className="sr-only">
        {t("helpCenter.searchLabel")}
      </label>
      <InputGroup className="flex-1">
        <InputGroupAddon>
          <Icons.Search aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          id="help-center-search"
          type="search"
          name="q"
          dir="auto"
          maxLength={HELP_SEARCH_MAX_CHARS}
          defaultValue={query}
          placeholder={t("helpCenter.searchPlaceholder")}
          className="[&::-webkit-search-cancel-button]:hidden"
        />
      </InputGroup>
      <Button type="submit" variant="outline">
        {t("helpCenter.searchSubmit")}
      </Button>
    </form>
  );
}
