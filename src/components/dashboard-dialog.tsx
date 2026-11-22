import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { ModalWindow } from "./modal-window";
import { Button } from "./ui/button";

export function DashboardDialog({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const close = useRef(onClose); close.current = onClose;
  const previous = useRef<HTMLElement | null>(null);
  if (previous.current === null && typeof document !== "undefined") previous.current = document.activeElement as HTMLElement | null;
  useEffect(() => () => previous.current?.focus(), []);
  return <ModalWindow className={"dashboard-dialog" + (wide ? " dashboard-dialog-wide" : "")} aria-label={title} onCancel={event => { event.preventDefault(); close.current(); }}>
    <header className="dashboard-dialog-header"><h2>{title}</h2><Button variant="ghost" size="icon" aria-label={"Close " + title} onClick={onClose}><X size={20} /></Button></header>{children}
  </ModalWindow>;
}
