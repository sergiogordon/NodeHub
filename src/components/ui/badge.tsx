import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

const badgeVariants = cva("status-badge inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-[11px] font-medium tracking-wide", {
  variants: {
    variant: {
      success: "badge-success",
      warning: "badge-warning",
      muted: "badge-muted",
      info: "badge-info",
    },
  },
  defaultVariants: { variant: "muted" },
});

export interface BadgeProps extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}
