"use client";

import { Command as CommandPrimitive } from "cmdk";
import * as React from "react";

import { cn } from "@workspace/ui";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "#components/dialog";
import { Icons } from "#components/icons";
import { InputGroup, InputGroupAddon } from "#components/input-group";

/**
 * `hasIcons`: every row starts with a 24 px picture or icon box. The field's
 * icon and the headings then start where a 16 px icon does, and typed text
 * where the names do.
 */
function Command({
  className,
  hasIcons = false,
  ...props
}: React.ComponentProps<typeof CommandPrimitive> & {
  hasIcons?: boolean;
}) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "bg-popover text-popover-foreground flex size-full flex-col overflow-hidden rounded-xl!",
        hasIcons &&
          "[&_[cmdk-group-heading]]:px-3! [&_[data-slot=command-input-wrapper]]:px-2 [&_[data-slot=command-input]]:ps-0! [&_[data-slot=input-group]]:gap-3.5",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A search window near the top of the screen, so the field stays in place
 * while the results change. `className` makes it wider or moves it.
 */
function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string;
  description?: string;
  className?: string;
  showCloseButton?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Dialog {...props}>
      {/* Inside the popup: outside it the hidden title stayed in the page
          while closed, as an h2 ahead of the page's h1 (#271 audit). */}
      <DialogContent
        className={cn(
          "top-2 max-w-[calc(100%-1rem)] translate-y-0 overflow-hidden rounded-xl! p-0 sm:top-18 sm:max-w-160",
          "[&_[data-slot=command-input-wrapper]_[data-slot=input-group]]:h-12! [&_[data-slot=command-list]]:max-h-[min(32rem,calc(100dvh-8rem))] sm:[&_[data-slot=command-list]]:max-h-[min(32rem,calc(100dvh-12rem))]",
          className,
        )}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div data-slot="command-input-wrapper" className="border-b px-1 pb-0">
      <InputGroup className="h-10! gap-0.5 rounded-lg! border-none bg-transparent shadow-none!">
        <CommandPrimitive.Input
          data-slot="command-input"
          className={cn(
            "placeholder:text-muted-foreground w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
          {...props}
        />
        <InputGroupAddon>
          <Icons.Search className="size-4 shrink-0" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        // The scrollbar is hidden, so a fade says there is more. The marked
        // row is scrolled clear of it. Only where the browser can lift the fade at
        // the ends: without that it would grey the first row for good. Shorter
        // than a row, so a whole row never looks switched off.
        "no-scrollbar supports-[animation-timeline:scroll()]:scroll-fade-y scroll-fade-5 max-h-72 scroll-py-5 overflow-x-hidden overflow-y-auto outline-none",
        className,
      )}
      {...props}
    />
  );
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn("py-6 text-center text-sm", className)}
      {...props}
    />
  );
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "text-foreground [&_[cmdk-group-heading]]:text-muted-foreground overflow-hidden p-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium",
        className,
      )}
      {...props}
    />
  );
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("bg-border -mx-1 h-px w-auto", className)}
      {...props}
    />
  );
}

function CommandItem({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground not-data-[selected=true]:[&_svg:not([class*='text-'])]:text-muted-foreground relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 max-md:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "text-muted-foreground group-data-selected/command-item:text-foreground ms-auto text-xs tracking-widest",
        className,
      )}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
