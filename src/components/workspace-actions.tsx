import { ArrowRight, LockKeyhole } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { operatorContextHref } from "../lib/operator-context";

type WorkspaceAction = { label: string; href?: string; detail: string; disabled?: boolean; icon?: ReactNode };

export function WorkspaceActions({ title, description, actions }: { title: string; description: string; actions: WorkspaceAction[] }) {
  return <Card className="workspace-actions"><CardHeader><CardTitle>{title}</CardTitle><p className="panel-note mt-1">{description}</p></CardHeader><CardContent><div className="workspace-action-grid">{actions.map(action => action.disabled || !action.href ? <div key={action.label} className="workspace-action is-disabled" aria-disabled="true"><span className="workspace-action-icon"><LockKeyhole size={15} aria-hidden="true" /></span><span className="min-w-0"><strong>{action.label}</strong><span>{action.detail}</span></span></div> : <a key={action.label} className="workspace-action" href={operatorContextHref(action.href)}><span className="workspace-action-icon">{action.icon ?? <ArrowRight size={15} aria-hidden="true" />}</span><span className="min-w-0"><strong>{action.label}</strong><span>{action.detail}</span></span><ArrowRight className="workspace-action-arrow" size={15} aria-hidden="true" /></a>)}</div></CardContent></Card>;
}
