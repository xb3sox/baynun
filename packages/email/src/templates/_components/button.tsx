import { cva } from "class-variance-authority";
import { Button as ReactEmailButton, Section } from "react-email";

import { cn } from "@workspace/ui";

import type { VariantProps } from "class-variance-authority";
import type { ButtonProps as ReactEmailButtonProps } from "react-email";

/** 44 px high: 13 px of padding around an 18 px line. */
const buttonVariants = cva(
  "box-border inline-block rounded-lg px-5 py-[13px] text-center text-[15px] font-semibold",
  {
    variants: {
      variant: {
        default: "e-button bg-primary text-primary-foreground",
        destructive:
          "e-button-danger bg-destructive text-destructive-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

type ButtonProps = ReactEmailButtonProps & VariantProps<typeof buttonVariants>;

/** The email's one action, at the start of its own line. */
export const Button = ({ variant, className, ...props }: ButtonProps) => (
  // The space around it is cell padding: Outlook drops a link's margin.
  <Section className="pt-2 pb-6">
    <ReactEmailButton
      data-email-button
      className={cn(buttonVariants({ variant }), className)}
      {...props}
    />
  </Section>
);
