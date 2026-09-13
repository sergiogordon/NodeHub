import { type ReactNode, useId, useState } from "react";
import { cn } from "../../lib/utils";

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function Tooltip({ content, children, className }: { content: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <span className={cn("ui-tooltip-wrap", className)} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
    <span aria-describedby={open ? id : undefined}>{children}</span>
    {open && content != null && <span role="tooltip" id={id} className="ui-tooltip">{content}</span>}
  </span>;
}
