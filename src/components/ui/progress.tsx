import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export function Progress({ value, className, ...props }: HTMLAttributes<HTMLDivElement> & { value: number }) {
  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-emerald-100", className)} {...props}>
      <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}
