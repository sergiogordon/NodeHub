import type { InputHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

/** Native checkbox semantics with the shared shadcn switch treatment. */
export function Switch({ className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  return <input {...props} type="checkbox" role="switch" data-slot="switch" className={cn("ui-switch", className)} />;
}
