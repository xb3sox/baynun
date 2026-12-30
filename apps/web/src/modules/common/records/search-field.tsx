"use client";

import { useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@workspace/ui-web/input-group";

export function SearchField({
  value,
  onChange,
  label,
  placeholder = label,
  className,
  maxLength,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
  maxLength?: number;
}) {
  const { t } = useTranslation("common");
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange("");
    input.current?.focus();
  };
  return (
    <InputGroup className={cn("min-h-11 min-w-0 md:min-h-9", className)}>
      <InputGroupAddon>
        <Icons.Search aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={input}
        type="search"
        className="min-w-0 [&::-webkit-search-cancel-button]:hidden"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            value &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            event.stopPropagation();
            clear();
          }
        }}
        placeholder={placeholder}
        aria-label={label}
        maxLength={maxLength}
      />
      {value && (
        <InputGroupAddon align="inline-end" className="p-0">
          <InputGroupButton
            size="icon-sm"
            className="size-11"
            aria-label={t("uxClearSearch")}
            onClick={clear}
          >
            <Icons.X aria-hidden />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
