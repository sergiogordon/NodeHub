import { useEffect, useRef, useState, type ReactNode } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";

export function DataTable({ headers, rows, label = "Records", empty = "No records returned.", unavailable = false }: { headers: string[]; rows: ReactNode[][]; label?: string; empty?: string; unavailable?: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setOverflow(element.scrollWidth > element.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [rows, headers, unavailable]);
  if (unavailable || !rows.length) return <p className="py-10 text-center text-sm text-slate-600">{unavailable ? "These records are temporarily unavailable. Refresh to try again." : empty}</p>;
  return <>
    {overflow && <p className="mb-2 text-xs text-slate-600">Scroll horizontally to see all columns.</p>}
    <div ref={viewport} tabIndex={overflow ? 0 : undefined} role={overflow ? "region" : undefined} aria-label={overflow ? label + " — horizontally scrollable" : undefined} className="overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
      <Table aria-label={label}><TableHeader><TableRow>{headers.map(header => <TableHead key={header} scope="col">{header}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{rows.map((row, i) => <TableRow key={i}>{row.map((cell, j) => <TableCell key={j} className="tabular-nums">{cell}</TableCell>)}</TableRow>)}</TableBody>
      </Table>
    </div>
  </>;
}
