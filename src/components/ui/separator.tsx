import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export function Separator({ className, orientation = "horizontal", ...props }: HTMLAttributes<HTMLDivElement> & { orientation?: "horizontal" | "vertical" }) {
  return <div role="separator" aria-orientation={orientation} className={cn("ui-separator", orientation === "vertical" ? "ui-separator-vertical" : "ui-separator-horizontal", className)} {...props} />;
}
