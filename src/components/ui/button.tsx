import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-50 active:translate-y-px",
  {
    variants: {
      variant: {
        default: "bg-[var(--button-bg)] text-[var(--accent-ink)] shadow-sm hover:bg-[var(--accent-hover)]",
        destructive: "bg-[var(--danger)] text-white hover:opacity-90",
        secondary: "bg-[var(--surface-inset)] text-[var(--text-strong)] hover:bg-[var(--surface-hover)]",
        link: "text-[var(--accent-strong)] underline-offset-4 hover:underline",
        outline: "border border-[var(--border)] bg-transparent text-[var(--text)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-strong)]",
        ghost: "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-strong)]",
      },
      size: {
        default: "min-h-11 px-3.5 py-2 sm:min-h-9 sm:py-1.5",
        sm: "min-h-11 min-w-11 px-3 text-[length:var(--type-label)] sm:min-h-8 sm:min-w-8",
        icon: "h-11 w-11 sm:h-9 sm:w-9",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild = false, type = "button", ...props }: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return <Comp data-slot="button" type={type} className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}
