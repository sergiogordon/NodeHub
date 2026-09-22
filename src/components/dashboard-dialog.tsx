import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./ui/button";

export function DashboardDialog({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); previous?.focus(); };
  }, []);
  return <dialog ref={ref} className={"dashboard-dialog" + (wide ? " dashboard-dialog-wide" : "")} aria-label={title} onCancel={event => { event.preventDefault(); close.current(); }}>
    <header className="dashboard-dialog-header"><h2>{title}</h2><Button variant="ghost" size="icon" aria-label={"Close " + title} onClick={onClose}><X size={20} /></Button></header>{children}
  </dialog>;
}
