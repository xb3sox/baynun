"use client";

import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import * as React from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { useDirection } from "@workspace/ui-web/direction";
import { Icons } from "@workspace/ui-web/icons";

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 fixed inset-0 z-50 bg-(--scrim) duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
        className,
      )}
      {...props}
    />
  );
}

/**
 * `sm` shows a record, `md` edits one, `lg` holds a long form. With a size the
 * sheet is full width on a phone and only its `SheetBody` scrolls, so the
 * title and the buttons stay in view.
 */
const SHEET_SIZES = {
  sm: "data-[side=left]:sm:max-w-120 data-[side=right]:sm:max-w-120",
  md: "data-[side=left]:sm:max-w-140 data-[side=right]:sm:max-w-140",
  lg: "data-[side=left]:sm:max-w-160 data-[side=right]:sm:max-w-160",
} as const;

function SheetContent({
  className,
  children,
  side: sideProp,
  showCloseButton = true,
  portal,
  overlay,
  size,
  ...props
}: SheetPrimitive.Popup.Props & {
  size?: keyof typeof SHEET_SIZES;
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
  portal?: SheetPrimitive.Portal.Props;
  overlay?: SheetPrimitive.Backdrop.Props;
}) {
  const { t } = useTranslation("common");
  const direction = useDirection();
  // Default to the inline-end edge: right in LTR, left in RTL. `side` stays physical.
  const side = sideProp ?? (direction === "rtl" ? "left" : "right");
  return (
    <SheetPortal {...portal}>
      <SheetOverlay {...overlay} />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-has-close={showCloseButton || undefined}
        data-side={side}
        className={cn(
          "bg-background data-open:animate-in data-closed:animate-out data-[side=right]:data-closed:slide-out-to-right-10 data-[side=right]:data-open:slide-in-from-right-10 data-[side=left]:data-closed:slide-out-to-left-10 data-[side=left]:data-open:slide-in-from-left-10 data-[side=top]:data-closed:slide-out-to-top-10 data-[side=top]:data-open:slide-in-from-top-10 data-closed:fade-out-0 data-open:fade-in-0 data-[side=bottom]:data-closed:slide-out-to-bottom-10 data-[side=bottom]:data-open:slide-in-from-bottom-10 fixed z-50 flex max-h-dvh flex-col gap-4 overflow-y-auto overscroll-contain bg-clip-padding text-sm shadow-lg transition duration-200 ease-in-out data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
          // It dims while a second window is open on top of it.
          "after:pointer-events-none after:absolute after:inset-0 after:z-20 after:bg-(--scrim) after:opacity-0 after:transition-opacity after:duration-100 data-nested-dialog-open:after:opacity-100",
          size && [
            "gap-0 overflow-hidden data-[side=left]:w-full data-[side=right]:w-full",
            // It fills a phone's screen, so there is no edge to draw.
            "max-sm:data-[side=left]:border-r-0 max-sm:data-[side=right]:border-l-0",
            SHEET_SIZES[size],
          ],
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                variant="ghost"
                // Level with the title, and its icon ends where the text ends,
                // 16 px in.
                className="absolute end-0.5 top-2 size-11 focus-visible:-outline-offset-2 md:end-2 md:top-3.5 md:size-8"
                size="icon-sm"
              />
            }
          >
            <Icons.X />
            <span className="sr-only">{t("close")}</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        "flex min-w-0 flex-col gap-1.5 p-4 wrap-anywhere [[data-has-close]>&]:pe-14",
        className,
      )}
      {...props}
    />
  );
}

/** The part that scrolls in a sheet with a `size`. */
function SheetBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-body"
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-2",
        className,
      )}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-foreground text-lg font-semibold", className)}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetBody,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
