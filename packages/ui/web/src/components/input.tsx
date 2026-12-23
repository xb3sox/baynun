import { Input as InputPrimitive } from "@base-ui/react/input";
import * as React from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { Button } from "#components/button";
import { Icons } from "#components/icons";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "dark:bg-input/30 border-input focus-visible:border-ring focus-visible:outline-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 file:text-foreground placeholder:text-muted-foreground h-10 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-[3px] md:text-sm",
        className,
      )}
      {...props}
    />
  );
}

function PasswordInput({ className, ...props }: React.ComponentProps<"input">) {
  const { t } = useTranslation("auth");
  const [showPassword, setShowPassword] = React.useState(false);
  const [hasInput, setHasInput] = React.useState(Boolean(props.defaultValue));
  const disabled =
    props.disabled || !(props.value === undefined ? hasInput : props.value);
  const visible = showPassword && !disabled;

  return (
    <div className="relative">
      <Input
        type={visible ? "text" : "password"}
        className={cn("hide-password-toggle pe-10", className)}
        {...props}
        onChange={(event) => {
          const filled = event.currentTarget.value.length > 0;
          if (props.value === undefined) setHasInput(filled);
          if (!filled) setShowPassword(false);
          props.onChange?.(event);
        }}
      />
      <Button
        aria-controls={props.id}
        type="button"
        variant="ghost"
        size="sm"
        className="absolute end-0 top-0 h-full px-3 py-2 hover:bg-transparent"
        onClick={() => setShowPassword((prev) => !prev)}
        disabled={disabled}
      >
        {visible ? (
          <Icons.Eye className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Icons.EyeOff className="h-4 w-4" aria-hidden="true" />
        )}
        <span className="sr-only">
          {visible ? t("hidePassword") : t("showPassword")}
        </span>
      </Button>

      {/* hides browsers password toggles */}
      <style>{`
					.hide-password-toggle::-ms-reveal,
					.hide-password-toggle::-ms-clear {
						visibility: hidden;
						pointer-events: none;
						display: none;
					}
				`}</style>
    </div>
  );
}

export { Input, PasswordInput };
