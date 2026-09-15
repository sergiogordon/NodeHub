import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/utils";

export function Input({ className, type = "text", ...props }: ComponentPropsWithRef<"input">) {
  return <input data-slot="input" type={type} className={cn("ui-field", className)} {...props} />;
}
