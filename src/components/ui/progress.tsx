import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export function Progress({ value, className, ...props }: HTMLAttributes<HTMLDivElement> & { value: number }) {
  return (
    <div className={cn("progress-track h-2 w-full overflow-hidden rounded-full", className)} {...props}>
      <div className="progress-fill h-full rounded-full transition-[width]" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}
