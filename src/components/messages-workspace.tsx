import { Bell, CheckCircle2, Clock3, LockKeyhole, MessageSquare, Settings2 } from "lucide-react";
import type { AccountStatus } from "../lib/bff-client";
import { formatTimestampUtc } from "../lib/reward-format";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { MetricStrip } from "./metric-strip";
import { WorkspaceActions } from "./workspace-actions";

const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();

export function MessagesWorkspace({ data, missing }: { data: AccountStatus; missing: string[] }) {
  const messaging = data.messaging;
  const unavailable = missing.includes("messaging.conversations") || !messaging;
  const preference = data.optedIn == null ? "—" : data.optedIn ? "Enabled" : "Not enabled";
  return <div className="space-y-5">
    <MetricStrip label="Messaging summary" items={[
      { label: "Conversations", value: unavailable ? "—" : count(messaging?.conversationCount), details: [unavailable ? "Not returned" : "Account summary"] },
      { label: "Unread", value: unavailable ? "—" : count(messaging?.unreadCount), details: ["Conversation counts only"] },
      { label: "Last activity", value: unavailable ? "—" : formatTimestampUtc(messaging?.lastMessageAt), details: ["Provider timestamp"] },
      { label: "Messaging preference", value: preference, details: ["Opt-in state"] },
    ]} />

    <div className="messages-grid">
      <Card className="message-center-panel"><CardHeader className="message-panel-header"><div><CardTitle>Inbox</CardTitle><p className="panel-note mt-1">A NodeHub-native message center for account conversations.</p></div><Badge variant={unavailable ? "muted" : "info"}>{unavailable ? "Unavailable" : "Read-only preview"}</Badge></CardHeader><CardContent>
        <div className="message-empty-state" role={unavailable ? "status" : "note"}><span className="message-empty-icon" aria-hidden="true"><MessageSquare size={22} /></span><div><h3>{unavailable ? "Message counts are unavailable" : "Conversation content is not connected"}</h3><p id="messages-content-boundary">{unavailable ? "The provider did not return conversation summaries for this account. NodeHub will not fill the inbox with placeholders." : "The verified read projection includes counts and last-activity timestamps only. Message bodies, participants, and conversation IDs are intentionally excluded until their subject boundary is verified."}</p></div></div>
        <div className="message-action-row"><Button variant="outline" disabled title="Conversation identifiers and message bodies are not in the verified read projection" aria-describedby="messages-content-boundary"><MessageSquare size={14} aria-hidden="true" />Open conversation</Button><Button variant="outline" disabled title="A verified conversation read is required before marking a message as read" aria-describedby="messages-content-boundary"><Bell size={14} aria-hidden="true" />Mark as read</Button><Button variant="outline" disabled title="Messaging writes are not authorized or verified" aria-describedby="messages-content-boundary"><LockKeyhole size={14} aria-hidden="true" />Send message</Button></div>
      </CardContent></Card>
      <Card className="message-status-panel"><CardHeader><CardTitle>Messaging status</CardTitle><p className="panel-note mt-1">The account signals NodeHub can safely display today.</p></CardHeader><CardContent><dl className="message-status-list"><div><dt><CheckCircle2 size={15} aria-hidden="true" />Unread count</dt><dd>{unavailable ? "Not reported" : count(messaging?.unreadCount)}</dd></div><div><dt><Clock3 size={15} aria-hidden="true" />Last activity</dt><dd>{unavailable ? "Not reported" : formatTimestampUtc(messaging?.lastMessageAt)}</dd></div><div><dt><Settings2 size={15} aria-hidden="true" />Opt-in preference</dt><dd>{preference}</dd></div></dl><p className="panel-note mt-5 border-t border-[var(--border-soft)] pt-4">Opt-in state is a provider read. Changing it remains disabled until mutation authorization and readback are verified.</p></CardContent></Card>
    </div>

    <div className="coverage-callout" role="note"><LockKeyhole size={16} aria-hidden="true" /><div><strong>Conversation content is intentionally gated</strong><p>NodeHub has observed conversation-list and conversation-detail routes, but the safe dashboard projection strips identifiers and message bodies. This protects the account boundary while keeping the page ready for a verified read-only inbox.</p></div></div>
    <WorkspaceActions title="Messaging actions" description="Keep account communication connected to the surrounding operator workflow." actions={[{ label: "Review security state", href: "#/security", detail: "Inspect verification and account-level session signals." }, { label: "Review messaging preference", href: "#/settings", detail: "Keep preference review near the rest of the account settings." }, { label: "Open conversation content", detail: "Waiting for a verified conversation-detail projection.", disabled: true }]} />
  </div>;
}
