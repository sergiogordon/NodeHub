import { useRef, type ComponentProps } from "react";
import { useWindowMotion } from "../lib/window-motion";

/**
 * A native modal dialog that is open for as long as it is mounted. Its own
 * component, because the exit has to be measured before React removes it.
 */
export function ModalWindow({ onClose, ...props }: Omit<ComponentProps<"dialog">, "ref" | "open">) {
  const ref = useRef<HTMLDialogElement>(null);
  useWindowMotion(ref);
  // A replayed effect closes and reopens it; that close event is not a person closing it.
  return <dialog {...props} ref={ref} onClose={event => { if (!event.currentTarget.open) onClose?.(event); }} />;
}
