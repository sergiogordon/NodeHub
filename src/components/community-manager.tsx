import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  communityError,
  controlCommunityCampaign,
  createCommunityCampaign,
  decideCommunityDraft,
  fetchCommunityAnalytics,
  fetchCommunityAutonomy,
  fetchCommunityWorkflowStatus,
  fetchUloDirectory,
  lintCommunityDraftClient,
  maskLicenseId,
  requestCommunity,
  requestCommunityAudience,
  resolveCommunityTicket,
  saveCommunityAutonomy,
  saveCommunityBrief,
  saveCommunityWebhook,
  saveUloNote,
  testCommunityWebhook,
  triggerCommunitySweep,
  type CommunityAnalytics,
  type CommunityAudience,
  type CommunityAutonomySettings,
  type CommunityAutonomyTier,
  type CommunityBroadcast,
  type CommunityBroadcastAutonomyMode,
  type CommunityCampaignCopyMode,
  type CommunityCampaignSegmentType,
  type CommunityCommand,
  type CommunityDraft,
  type CommunityPolicy,
  type CommunityStatus,
  type CommunityTicket,
  type CommunityUloDirectoryEntry,
  type CommunityWorkflowStatus,
} from '../lib/broadcast-community';
import { LicenseMessagingError } from '../lib/bff-client';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Badge } from './ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { Progress } from './ui/progress';
import { Switch } from './ui/switch';
import {
  DEMO_COMMUNITY_ANALYTICS,
  DEMO_COMMUNITY_AUDIENCE,
  DEMO_COMMUNITY_AUTONOMY,
  DEMO_COMMUNITY_STATUS,
  DEMO_COMMUNITY_WORKFLOW_STATUS,
  DEMO_ULO_DIRECTORY,
} from '../lib/community-demo';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const REASON_LABELS: Record<string, string> = {
  NEW_ENROLLMENT: 'New enrollment',
  RECENT_ENROLLMENT: 'Recently enrolled',
  ENGAGED_CHECK_IN_DUE: 'Engaged check-in due',
  ENGAGED_CHECK_IN: 'Engaged check-in due',
  ONE_USEFUL_FOLLOWUP: 'One useful follow-up',
  HELP_AFTER_PREVIOUS_ENGAGEMENT: 'Help after earlier engagement',
  SHARED_COOLDOWN_ACTIVE: 'Shared contact cooldown',
  SHARED_CONTACT_COOLDOWN: 'Shared contact cooldown',
  ENGAGED_RECIPIENT_COOLDOWN: 'Engaged recipient cooldown',
  FIRST_NONRESPONSE_COOLDOWN: 'Waiting after first unanswered message',
  SECOND_NONRESPONSE_PAUSE: 'Paused after second unanswered message',
  WAITING_FOR_REPLY: 'Waiting for a reply',
  PROVIDER_OPT_OUT: 'Provider opt-out (STOP)',
  PROVIDER_RESTRICTED: 'Provider restricted',
  RECIPIENT_MUTED: 'Muted by you',
  OWNER_PAUSED: 'Planning paused',
  QUIET_HOURS: 'Quiet hours',
  OUTSIDE_SCHEDULE: 'Outside check-in days',
  RECIPIENT_WEEK_LIMIT: 'Weekly limit reached',
  REVIEW_ALREADY_PENDING: 'Review already pending',
  OPEN_SUPPORT_ISSUE: 'Support hold (open issue)',
  INBOUND_NEEDS_SUPPORT: 'Recipient needs support',
  INBOUND_ON_ANOTHER_LICENSE: 'Replied on another license',
  NO_MEANINGFUL_REASON: 'No useful reason to message',
  NO_FRESH_WELCOME_REASON: 'No new enrollment to welcome',
  EVIDENCE_STALE: 'Activity data out of date',
  HISTORY_INCOMPLETE: 'Conversation history incomplete',
  SIGN_IN_REQUIRED: 'Sign-in required',
  PROVIDER_SESSION_UNAVAILABLE: 'Provider session unavailable',
  SUPPORT_STATE_UNKNOWN: 'Support state unknown',
  SUPPRESSED: 'Suppressed',
  REJECTED: 'Rejected',
  APPROVED: 'Approved',
  VERIFIED: 'Delivered',
  UNCONFIRMED: 'Unconfirmed',
  DISPATCHING: 'Sending',
  WELCOME: 'Welcome',
  CHECK_IN: 'Check-in',
  USEFUL_FOLLOWUP: 'Useful follow-up',
  INBOUND_REPLY: 'Inbound reply',
  BROADCAST_ITEM: 'Broadcast item',
  FOLLOWUP: 'Follow-up',
  SERGS_CALL: "Serg's Call",
};

const LINT_FLAG_LABELS: Record<string, string> = {
  empty_body: 'Draft cannot be empty',
  sentence_count_low: 'Too short (<2 sentences)',
  sentence_count_high: 'Too long (>4–5 sentences)',
  forbidden_dash: 'Contains dash (— / – / -)',
  forbidden_semicolon: 'Contains semicolon (;)',
  curly_quotes: 'Contains curly quotes',
  missing_contraction: 'Use contractions',
  possible_comma_splice: 'Possible comma splice',
  robotic_phrase: 'Robotic phrase detected',
  forbidden_keep_nodes_running: 'Remove "keep your nodes running"',
  forbidden_pass_it_along: 'Remove "pass it along"',
  retired_uptime_closer: 'Retired uptime closer',
  forbidden_promise_or_timeline: 'Avoid promises or timelines',
  forbidden_30d_or_fleet_uptime: 'Never cite 30d or fleet uptime',
  unexpected_uptime_mention: 'Remove uptime mention',
  telegram_or_mod_reference: 'Never quote Telegram or mods',
  period_after_url: 'Remove period right after URL',
  repeated_link: 'Repeated URL already sent in thread',
  missing_claim_followup_ask: 'Ask ULO to confirm once submitted',
  sergs_call: "Serg's Call (money / payout / claim)",
  brief_stale: 'Brief is >3 days stale',
  brief_conflict: 'Brief conflicts with approved CCV lines',
};

const SEGMENT_LABELS: Record<CommunityCampaignSegmentType, string> = {
  all_eligible: 'All Eligible',
  license_group: 'License Group',
  low_uptime_offline: 'Low 7D Uptime / Offline',
  new_onboarding: 'New Onboarding',
  expiring_leases: 'Expiring Leases',
};

const reason = (value: string) => {
  const key = value.trim().toUpperCase().replaceAll(/[\s-]+/g, '_');
  const label = REASON_LABELS[key];
  if (label) return label;
  const words = value.trim().toLowerCase().replaceAll(/[_\s-]+/g, ' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Unknown reason';
};

const lintLabel = (flag: string) => LINT_FLAG_LABELS[flag] ?? flag.replaceAll('_', ' ');

const WHOLE_NUMBER = /^\s*\d+\s*$/;
function parseDraft(raw: string) { return WHOLE_NUMBER.test(raw) ? Number.parseInt(raw, 10) : null; }
function draftInRange(raw: string, min: number, max: number) { const parsed = parseDraft(raw); return parsed !== null && parsed >= min && parsed <= max; }
function clampDraft(raw: string, min: number, max: number, fallback: number) {
  const parsed = parseDraft(raw);
  return parsed === null ? fallback : Math.min(max, Math.max(min, parsed));
}

const NUMBER_FIELDS = [
  ['cadenceDays', 'Check-in interval (days)', 1, 90, 'timing'],
  ['followupDays', 'Follow-up wait (days)', 7, 90, 'timing'],
  ['secondPauseDays', 'Second pause (days)', 30, 365, 'timing'],
  ['sharedCooldownHours', 'Shared cooldown (hours)', 24, 720, 'limits'],
  ['perRecipientWeek', 'Messages per ULO per week', 1, 3, 'limits'],
  ['dailyLimit', 'Daily review limit', 1, 25, 'limits'],
  ['cumulativeLimit', 'Total review limit', 1, 100, 'limits'],
] as const;

type NumberKey = typeof NUMBER_FIELDS[number][0];
type CommunityView = 'reviews' | 'broadcast' | 'recipients' | 'settings';
const VIEWS: ReadonlyArray<readonly [CommunityView, string]> = [
  ['reviews', 'Review queue'],
  ['broadcast', 'Campaigns & wording'],
  ['recipients', 'ULO directory & tickets'],
  ['settings', 'Settings & integrations'],
];
const DEFAULT_AUTONOMY: CommunityAutonomySettings = {
  welcomesMode: 'review',
  checkinsMode: 'review',
  repliesMode: 'review',
  broadcastsMode: 'review',
  dailyAutoCap: 10,
};

const AUTONOMY_TIER_LABELS: Record<CommunityAutonomyTier, string> = {
  review: 'Review Everything',
  guardrailed: 'Guardrailed Auto-Send',
  autopilot: 'Supervised Autopilot',
};

const panelId = (id: CommunityView) => `community-${id}`;

function formatTimestamp(ms: number | string | null | undefined): string {
  if (ms == null) return '—';
  const date = typeof ms === 'number' ? new Date(ms) : new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : '—';
}

export function CommunityManagerWorkspace({
  available,
  demo = false,
  onUnauthorized,
}: {
  available: boolean;
  demo?: boolean;
  onUnauthorized: () => void;
}) {
  if (demo) return <CommunityManager demo onUnauthorized={onUnauthorized} />;
  if (!available) {
    return (
      <section aria-label="Community Manager access" className="state-callout p-4 text-sm">
        <h2 className="font-semibold">Owner access required</h2>
        <p className="mt-2">
          Community Manager controls and recipient reviews are available to the account owner when the feature is enabled for review.
        </p>
        <a href="#/messages" className="mt-3 inline-block underline">Open Messages</a>
      </section>
    );
  }
  return <CommunityManager onUnauthorized={onUnauthorized} />;
}

function CommunityManager({ onUnauthorized, demo = false }: { onUnauthorized: () => void; demo?: boolean }) {
  const [view, setView] = useState<CommunityView>('reviews');
  const [data, setData] = useState<CommunityStatus | null>(demo ? DEMO_COMMUNITY_STATUS : null);
  const [workflow, setWorkflow] = useState<CommunityWorkflowStatus | null>(demo ? DEMO_COMMUNITY_WORKFLOW_STATUS : null);
  const [draft, setDraft] = useState<CommunityPolicy | null>(demo ? DEMO_COMMUNITY_STATUS.policy : null);
  const [numberDrafts, setNumberDrafts] = useState<Partial<Record<NumberKey, string>>>({});
  const [broadcastDraft, setBroadcastDraft] = useState<CommunityBroadcast | null>(null);
  const [audience, setAudience] = useState<CommunityAudience | null>(demo ? DEMO_COMMUNITY_AUDIENCE : null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [pageNo, setPageNo] = useState(1);
  const [progress, setProgress] = useState<string | null>(null);

  // Inline draft editing state
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [ticketNotes, setTicketNotes] = useState<Record<string, string>>({});

  // Segmented campaign creation state
  const [campTitle, setCampTitle] = useState('');
  const [campSegment, setCampSegment] = useState<CommunityCampaignSegmentType>('all_eligible');
  const [campGroup, setCampGroup] = useState('');
  const [campCopyMode, setCampCopyMode] = useState<CommunityCampaignCopyMode>('reusable');
  const [campTemplate, setCampTemplate] = useState('');

  // Brief & GrokBot webhook form state
  const [briefTitle, setBriefTitle] = useState(demo ? (DEMO_COMMUNITY_WORKFLOW_STATUS.latestBrief?.title ?? '') : '');
  const [briefBody, setBriefBody] = useState(demo ? (DEMO_COMMUNITY_WORKFLOW_STATUS.latestBrief?.body ?? '') : '');
  const [webhookUrl, setWebhookUrl] = useState(demo ? (DEMO_COMMUNITY_WORKFLOW_STATUS.webhookConfig?.webhookUrl ?? '') : '');
  const [webhookEnabled, setWebhookEnabled] = useState(demo ? Boolean(DEMO_COMMUNITY_WORKFLOW_STATUS.webhookConfig?.enabled) : false);

  // Phase 5: 3-tier autonomy, ULO directory, and analytics state
  const [autonomy, setAutonomy] = useState<CommunityAutonomySettings>(demo ? DEMO_COMMUNITY_AUTONOMY : DEFAULT_AUTONOMY);
  const [autonomyDraft, setAutonomyDraft] = useState<CommunityAutonomySettings>(demo ? DEMO_COMMUNITY_AUTONOMY : DEFAULT_AUTONOMY);
  const [analytics, setAnalytics] = useState<CommunityAnalytics | null>(demo ? DEMO_COMMUNITY_ANALYTICS : null);
  const [analyticsDays, setAnalyticsDays] = useState<number>(30);
  const [directory, setDirectory] = useState<CommunityUloDirectoryEntry[] | null>(demo ? DEMO_ULO_DIRECTORY : null);
  const [directorySearch, setDirectorySearch] = useState('');
  const [directoryNotes, setDirectoryNotes] = useState<Record<string, string>>({});
  const [directoryTags, setDirectoryTags] = useState<Record<string, string>>({});

  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const restoreReviewFocus = useRef(false);
  const viewNavigation = useRef<HTMLDivElement>(null);
  const [tabCue, setTabCue] = useState({ start: false, end: false });
  const returnFocus = useRef<HTMLElement | null>(null);
  const noticeLine = useRef<HTMLParagraphElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const locked = useRef(false);

  const syncWorkflowForms = useCallback((wf: CommunityWorkflowStatus) => {
    setWorkflow(wf);
    if (wf.latestBrief) {
      setBriefTitle((prev) => prev || wf.latestBrief?.title || '');
      setBriefBody((prev) => prev || wf.latestBrief?.body || '');
    }
    if (wf.webhookConfig) {
      setWebhookUrl(wf.webhookConfig.webhookUrl);
      setWebhookEnabled(wf.webhookConfig.enabled);
    }
    if (wf.autonomy) {
      setAutonomy(wf.autonomy);
      setAutonomyDraft(wf.autonomy);
    }
    if (wf.analytics) {
      setAnalytics(wf.analytics);
    }
  }, []);

  const loadWorkflow = useCallback(async (signal?: AbortSignal) => {
    if (demo) return;
    try {
      const [wf, autonomyRes, analyticsRes, directoryRes] = await Promise.all([
        fetchCommunityWorkflowStatus(signal),
        fetchCommunityAutonomy(signal).catch(() => null),
        fetchCommunityAnalytics(analyticsDays, signal).catch(() => null),
        fetchUloDirectory(undefined, signal).catch(() => null),
      ]);
      if (!signal?.aborted) {
        syncWorkflowForms(wf);
        if (autonomyRes) {
          setAutonomy(autonomyRes);
          setAutonomyDraft(autonomyRes);
        }
        if (analyticsRes) setAnalytics(analyticsRes);
        if (directoryRes) setDirectory(directoryRes);
      }
    } catch (cause) {
      if (cause instanceof LicenseMessagingError && cause.status === 401) {
        onUnauthorized();
      }
      // Keep legacy policy controls functional even if workflow status is temporarily unavailable.
    }
  }, [analyticsDays, demo, onUnauthorized, syncWorkflowForms]);

  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    active.current = controller;
    void Promise.all([
      requestCommunity(undefined, controller.signal).then((value) => {
        if (!controller.signal.aborted && 'policy' in value) {
          setData(value);
          setDraft(value.policy);
          setBroadcastDraft(value.policy.broadcast);
        }
      }),
      loadWorkflow(controller.signal),
    ]).catch((cause) => {
      if (!controller.signal.aborted) {
        setError(communityError(cause));
        if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized();
      }
    });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, [onUnauthorized, demo, loadWorkflow]);

  const pendingDrafts = (workflow?.drafts ?? []).filter((d) => d.state === 'pending');
  const decidedDrafts = (workflow?.drafts ?? []).filter((d) => d.state !== 'pending');
  const openTickets = (workflow?.tickets ?? []).filter((t) => t.state === 'open');
  const legacyPendingJobs = (data?.jobs ?? []).filter((j) => j.state === 'review');
  const pendingReviewCount = pendingDrafts.length + openTickets.length + (pendingDrafts.length === 0 ? legacyPendingJobs.length : 0);

  useEffect(() => {
    const list = viewNavigation.current;
    if (!list) return;
    const update = () => {
      const start = list.scrollLeft > 1;
      const end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      setTabCue((cue) => (cue.start === start && cue.end === end ? cue : { start, end }));
    };
    update();
    list.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [pendingReviewCount]);

  useEffect(() => {
    if (busy) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!target) return;
    const current = document.activeElement;
    if (current && current !== document.body) return;
    if (target.isConnected && !(target as HTMLButtonElement).disabled) target.focus();
    else noticeLine.current?.focus();
  }, [busy]);

  useEffect(() => {
    if (restoreReviewFocus.current) {
      reviewHeading.current?.focus();
      restoreReviewFocus.current = false;
    }
  }, [data, workflow]);

  const rememberFocus = () => {
    const el = document.activeElement;
    returnFocus.current = el instanceof HTMLElement && el !== document.body ? el : null;
  };

  async function runBusyAction(label: string, fn: (signal: AbortSignal) => Promise<void>) {
    if (demo || locked.current) return;
    rememberFocus();
    locked.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    setProgress(label);
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    try {
      await fn(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(communityError(cause));
        if (cause instanceof LicenseMessagingError && cause.status === 401) {
          setData(null);
          onUnauthorized();
        }
      }
    } finally {
      locked.current = false;
      if (!controller.signal.aborted) {
        setBusy(false);
        setProgress(null);
      }
    }
  }

  async function perform(command?: CommunityCommand) {
    const label =
      command?.action === 'broadcast' ? 'Recording reusable broadcast approval…'
        : command?.action === 'settings' ? 'Saving community controls…'
          : command?.action === 'generate' ? 'Preparing a tailored draft…'
            : command?.action === 'review' ? 'Recording review decision…'
              : (command?.action === 'contact' || command?.action === 'mute') ? 'Saving recipient protections…'
                : command?.action === 'preview' ? 'Checking recipient eligibility…'
                  : 'Refreshing community workspace…';

    await runBusyAction(label, async (signal) => {
      const [result] = await Promise.all([
        requestCommunity(command, signal),
        command ? Promise.resolve() : loadWorkflow(signal),
      ]);
      const value = 'policy' in result ? result : await requestCommunity(undefined, signal);
      if (signal.aborted || !('policy' in value)) return;
      restoreReviewFocus.current = command?.action === 'review';
      setData(value);
      if (!policyDirty || command?.action === 'settings' || command?.action === 'broadcast') setDraft(value.policy);
      if (!broadcastDirty || command?.action === 'broadcast') setBroadcastDraft(value.policy.broadcast);
      setNotice(
        command?.action === 'review'
          ? command.decision === 'approve'
            ? 'Message approved.'
            : 'Draft rejected. Nothing was sent.'
          : command?.action === 'broadcast'
            ? command.broadcast
              ? 'Reusable broadcast wording saved.'
              : 'Standard wording restored.'
            : command?.action === 'generate'
              ? 'Tailored draft prepared for your review.'
              : (command?.action === 'contact' || command?.action === 'mute')
                ? 'Recipient protections saved immediately.'
                : command?.action === 'settings'
                  ? command.policy.paused
                    ? 'Community planning paused.'
                    : 'Community controls saved for this account.'
                  : command?.action === 'preview'
                    ? 'Preview checked. Open Review queue to inspect.'
                    : 'Community workspace refreshed.',
      );
    });
  }

  async function handleDecideDraft(draftItem: CommunityDraft, decision: 'approve' | 'edit' | 'reject') {
    const editedBody = (draftEdits[draftItem.draftId] ?? draftItem.body).trim();
    if (decision === 'edit' && !editedBody) {
      setError('Draft body cannot be empty.');
      return;
    }
    const label = decision === 'reject' ? 'Rejecting draft…' : 'Approving and queuing message for delivery…';
    await runBusyAction(label, async (signal) => {
      await decideCommunityDraft(
        draftItem.draftId,
        decision === 'edit' ? { decision: 'edit', body: editedBody } : { decision },
        signal,
      );
      restoreReviewFocus.current = true;
      await loadWorkflow(signal);
      setDraftEdits((prev) => {
        const { [draftItem.draftId]: _, ...rest } = prev;
        return rest;
      });
      setNotice(
        decision === 'reject'
          ? 'Draft rejected. Nothing was sent.'
          : decision === 'edit'
            ? 'Edited draft saved and approved for delivery.'
            : 'Draft approved and queued for delivery.',
      );
    });
  }

  async function handleSweep() {
    await runBusyAction('Starting check-in sweep workflow…', async (signal) => {
      const res = await triggerCommunitySweep(signal);
      await loadWorkflow(signal);
      setNotice(`Check-in sweep started (run ${res.runId}). New drafts will appear in Review queue.`);
    });
  }

  async function handleGlobalPauseToggle() {
    if (!data || !draft) return;
    const nextPaused = !data.policy.paused;
    const nextPolicy = { ...data.policy, paused: nextPaused };
    await perform({ action: 'settings', revision: data.revision, policy: nextPolicy });
  }

  async function handleCreateCampaign(event: FormEvent) {
    event.preventDefault();
    if (!campTitle.trim() || !campTemplate.trim()) return;
    await runBusyAction('Launching segmented broadcast campaign…', async (signal) => {
      const res = await createCommunityCampaign(
        {
          title: campTitle.trim(),
          segment: {
            type: campSegment,
            ...(campSegment === 'license_group' && campGroup.trim() ? { groupName: campGroup.trim() } : {}),
          },
          copyMode: campCopyMode,
          templateBody: campTemplate.trim(),
        },
        signal,
      );
      await loadWorkflow(signal);
      setCampTitle('');
      setCampTemplate('');
      setCampGroup('');
      setNotice(
        res.started
          ? `Campaign "${res.campaign.title}" started (${res.campaign.totalCount} recipients).`
          : `Campaign "${res.campaign.title}" saved as a draft (${res.campaign.totalCount} recipients). Review it below, then confirm to send.`,
      );
    });
  }

  async function handleCampaignControl(campaignId: string, action: 'start' | 'pause' | 'resume') {
    await runBusyAction(action === 'pause' ? 'Pausing campaign…' : action === 'start' ? 'Starting campaign…' : 'Resuming campaign…', async (signal) => {
      await controlCommunityCampaign(campaignId, action, signal);
      await loadWorkflow(signal);
      setNotice(action === 'pause' ? 'Campaign paused.' : action === 'start' ? 'Campaign confirmed and started.' : 'Campaign resumed.');
    });
  }

  async function handleTicketAction(ticket: CommunityTicket, action: 'resolve' | 'hand_back') {
    const note = ticketNotes[ticket.ticketId]?.trim();
    await runBusyAction(action === 'resolve' ? 'Resolving ticket…' : 'Handing ticket back to AI…', async (signal) => {
      await resolveCommunityTicket(ticket.ticketId, { action, ...(note ? { note } : {}) }, signal);
      await loadWorkflow(signal);
      setTicketNotes((prev) => {
        const { [ticket.ticketId]: _, ...rest } = prev;
        return rest;
      });
      setNotice(action === 'resolve' ? 'Ticket marked resolved.' : 'Ticket handed back to Community Manager AI.');
    });
  }

  async function handleSaveBrief(event: FormEvent) {
    event.preventDefault();
    if (!briefBody.trim()) return;
    await runBusyAction('Saving Daily Unetwork Brief…', async (signal) => {
      await saveCommunityBrief(
        { title: briefTitle.trim() || 'Manual Unetwork Brief', body: briefBody.trim(), source: 'manual' },
        signal,
      );
      await loadWorkflow(signal);
      setNotice('Daily Unetwork Brief updated.');
    });
  }

  async function handleSaveWebhook(event: FormEvent) {
    event.preventDefault();
    await runBusyAction('Saving GrokBot approval webhook…', async (signal) => {
      await saveCommunityWebhook(
        { webhookUrl: webhookUrl.trim(), enabled: webhookEnabled, events: ['draft.pending', 'ticket.open'] },
        signal,
      );
      await loadWorkflow(signal);
      setNotice('GrokBot approval webhook saved.');
    });
  }

  async function handleTestWebhook() {
    await runBusyAction('Sending test approval card to GrokBot…', async (signal) => {
      const res = await testCommunityWebhook(signal);
      if (res.dispatched && res.ok) {
        setNotice(`Test approval card delivered (HTTP ${res.status ?? 200}).`);
      } else if (res.dispatched) {
        setError(`Webhook responded with HTTP ${res.status ?? 'error'}.`);
      } else {
        setError(`Test card not sent: ${res.reason ?? 'webhook_not_configured'}. Save an enabled webhook URL first.`);
      }
    });
  }

  async function loadAudience(next: string | null, page = 1) {
    await runBusyAction('Loading ULO directory…', async (signal) => {
      const value = await requestCommunityAudience(next, signal);
      if (!signal.aborted) {
        setAudience(value);
        setCursor(next);
        setPageNo(page);
      }
    });
  }

  async function handleSaveAutonomy(event: FormEvent) {
    event.preventDefault();
    if (demo) return;
    await runBusyAction('Saving 3-tier autonomy controls…', async (signal) => {
      const saved = await saveCommunityAutonomy(
        {
          welcomesMode: autonomyDraft.welcomesMode,
          checkinsMode: autonomyDraft.checkinsMode,
          repliesMode: autonomyDraft.repliesMode,
          broadcastsMode: autonomyDraft.broadcastsMode,
          dailyAutoCap: autonomyDraft.dailyAutoCap,
        },
        signal,
      );
      if (!signal.aborted) {
        setAutonomy(saved);
        setAutonomyDraft(saved);
        setNotice('Autonomy controls saved.');
      }
    });
  }

  async function handleDirectorySearch(event?: FormEvent) {
    event?.preventDefault();
    const q = directorySearch.trim();
    if (demo) {
      const needle = q.toLowerCase();
      setDirectory(
        needle
          ? DEMO_ULO_DIRECTORY.filter(
              (item) =>
                item.contactId.toLowerCase().includes(needle) ||
                item.licenseIds.some((l) => l.toLowerCase().includes(needle)) ||
                item.aliases.some((a) => a.toLowerCase().includes(needle)) ||
                item.note.toLowerCase().includes(needle) ||
                item.tags.some((t) => t.toLowerCase().includes(needle)),
            )
          : DEMO_ULO_DIRECTORY,
      );
      return;
    }
    await runBusyAction('Searching ULO directory…', async (signal) => {
      const entries = await fetchUloDirectory(q || undefined, signal);
      if (!signal.aborted) setDirectory(entries);
    });
  }

  async function handleSaveUloNote(entry: CommunityUloDirectoryEntry) {
    const note = (directoryNotes[entry.contactId] ?? entry.note).trim();
    const rawTags = directoryTags[entry.contactId] ?? entry.tags.join(', ');
    const tags = rawTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 12);
    await runBusyAction('Saving operator note…', async (signal) => {
      const saved = await saveUloNote(entry.contactId, note, tags, signal);
      if (!signal.aborted) {
        setDirectory((prev) =>
          prev
            ? prev.map((item) =>
                item.contactId === entry.contactId
                  ? { ...item, note: saved.note, tags: saved.tags, updatedAt: saved.updatedAt }
                  : item,
              )
            : prev,
        );
        setNotice(`Saved note for ${entry.aliases[0] ?? maskLicenseId(entry.licenseIds[0]) ?? entry.contactId.slice(0, 8)}.`);
      }
    });
  }

  async function handleAnalyticsDaysChange(days: number) {
    setAnalyticsDays(days);
    if (demo) {
      setAnalytics({ ...DEMO_COMMUNITY_ANALYTICS, days });
      return;
    }
    await runBusyAction('Refreshing analytics…', async (signal) => {
      const next = await fetchCommunityAnalytics(days, signal);
      if (!signal.aborted) setAnalytics(next);
    });
  }

  function changeView(next: CommunityView) {
    setView(next);
    setNotice(null);
    viewNavigation.current?.querySelector<HTMLButtonElement>(`[data-community-view="${next}"]`)?.focus();
  }

  function tabKeys(event: ReactKeyboardEvent<HTMLElement>, ids: CommunityView[]) {
    const at = ids.indexOf(view);
    let to = -1;
    if (event.key === 'ArrowRight') to = (at + 1) % ids.length;
    else if (event.key === 'ArrowLeft') to = (at - 1 + ids.length) % ids.length;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = ids.length - 1;
    if (to < 0) return;
    event.preventDefault();
    changeView(ids[to]);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (demo || !data || !draft) return;
    const committed: Partial<CommunityPolicy> = {};
    for (const [key, , min, max] of NUMBER_FIELDS) {
      const raw = numberDrafts[key];
      if (raw !== undefined) committed[key] = clampDraft(raw, min, max, draft[key]);
    }
    const policy = { ...draft, ...committed };
    if (!policy.timezone.trim() || !policy.quietStart || !policy.quietEnd) {
      setNotice(null);
      setError('Timezone and both quiet-hour times are required.');
      return;
    }
    setNumberDrafts({});
    setDraft(policy);
    void perform({ action: 'settings', revision: data.revision, policy });
  }

  const commitNumber = (key: NumberKey, min: number, max: number) => {
    const raw = numberDrafts[key];
    if (raw === undefined || !draft) return;
    setNumberDrafts(({ [key]: _, ...rest }) => rest);
    edit({ [key]: clampDraft(raw, min, max, draft[key]) });
  };

  const edit = (patch: Partial<CommunityPolicy>) => {
    setNotice(null);
    setDraft((value) => (value ? { ...value, ...patch } : value));
  };

  const policyDirty = Boolean(data && draft && JSON.stringify(data.policy) !== JSON.stringify(draft));
  const broadcastDirty = Boolean(data && JSON.stringify(data.policy.broadcast) !== JSON.stringify(broadcastDraft));
  const autonomyDirty = JSON.stringify(autonomy) !== JSON.stringify(autonomyDraft);
  const dirty = policyDirty || broadcastDirty || autonomyDirty;

  async function preparePage() {
    if (!audience || locked.current || dirty) return;
    await runBusyAction(`Checking 0 of ${audience.recipients.length} recipients…`, async (signal) => {
      let checked = 0;
      for (const recipient of audience.recipients) {
        await requestCommunity({ action: 'preview', licenseId: recipient.licenseId }, signal);
        checked++;
        setProgress(`Checked ${checked} of ${audience.recipients.length} recipients…`);
      }
      const value = await requestCommunity(undefined, signal);
      if (!signal.aborted && 'policy' in value) {
        setData(value);
        setDraft(value.policy);
        setNotice(`Checked ${checked} ULOs. Open Review queue to inspect prepared drafts.`);
      }
    });
  }

  const viewIds = VIEWS.map(([id]) => id);
  const briefIsStale = Boolean(workflow?.briefIsStale ?? workflow?.latestBrief?.isStale);

  function numberField(policy: CommunityPolicy, [key, label, min, max]: typeof NUMBER_FIELDS[number]) {
    const raw = numberDrafts[key];
    const invalid = raw !== undefined && !draftInRange(raw, min, max);
    const errorId = `community-${key}-range`;
    return (
      <label key={key}>
        {label}
        <Input
          type="number"
          inputMode="numeric"
          value={raw ?? String(policy[key])}
          min={min}
          max={max}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(e) => {
            const next = e.target.value;
            setNotice(null);
            setNumberDrafts((current) => ({ ...current, [key]: next }));
            if (draftInRange(next, min, max)) edit({ [key]: Number.parseInt(next, 10) });
          }}
          onBlur={() => commitNumber(key, min, max)}
        />
        {invalid && (
          <span id={errorId} role="status" className="community-range-note">
            Enter a whole number from {min} to {max}. It is adjusted to the nearest allowed value when you leave the field.
          </span>
        )}
      </label>
    );
  }

  return (
    <section className="community-manager space-y-5" aria-label="Community Manager workspace" data-unsaved-changes={dirty || undefined}>
      <details>
        <summary className="cursor-pointer text-sm font-medium">How Community Manager works</summary>
        <div className="mt-3 max-w-3xl space-y-2 text-sm text-[var(--text-muted)]">
          <p>
            Community Manager runs durable check-ins, inbound reply drafts, and segmented campaigns for your enrolled ULOs. Every draft enters Review Everything before anything is sent, and you can approve, edit inline, or reject in one click from NodeHub or GrokBot.
          </p>
          <p>
            Quiet hours, 72-hour shared cooldowns, nonresponse pauses, stop requests, and support holds are enforced automatically before every send.
          </p>
        </div>
      </details>

      {demo && (
        <div className="state-callout p-3 text-sm" role="note">
          <strong>Demo data.</strong> These drafts, campaigns, tickets, and integrations are examples; nothing can be saved or sent.
        </div>
      )}

      <div className="community-tabs" data-cue-start={tabCue.start || undefined} data-cue-end={tabCue.end || undefined}>
        <div ref={viewNavigation} role="tablist" aria-label="Community Manager sections" className="community-tablist">
          {VIEWS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`community-tab-${id}`}
              data-community-view={id}
              aria-selected={view === id}
              aria-controls={view === id && data ? panelId(id) : undefined}
              tabIndex={view === id ? 0 : -1}
              onClick={() => changeView(id)}
              onKeyDown={(event) => tabKeys(event, viewIds)}
            >
              {label}
              {id === 'reviews' ? ` (${pendingReviewCount})` : ''}
            </button>
          ))}
        </div>
      </div>

      <div className="community-note">
        <div className="flex flex-wrap items-center gap-2">
          {data && (
            <Badge variant={data.policy.paused ? 'warning' : data.policy.enabled ? 'success' : 'muted'}>
              {data.policy.enabled ? (data.policy.paused ? 'Planning paused' : 'Review Everything active') : 'Planning disabled'}
            </Badge>
          )}
          {briefIsStale && <Badge variant="warning">Brief stale (&gt;3d)</Badge>}
          <span>Every AI draft and check-in waits for your 1-click approval before delivery.</span>
        </div>
        {data && (
          <div className="community-actions">
            <Button size="sm" variant="outline" disabled={busy || demo} onClick={() => void handleGlobalPauseToggle()}>
              {data.policy.paused ? 'Resume planning' : 'Pause planning'}
            </Button>
            <Button size="sm" variant="outline" disabled={busy || demo} onClick={() => void handleSweep()}>
              Run check-in sweep
            </Button>
          </div>
        )}
      </div>

      {error && (
        <div className="community-error">
          <p role="alert">{error}</p>
          {!data && (
            <Button className="mt-3" size="sm" variant="outline" disabled={busy} onClick={() => void perform()}>
              Retry loading community controls
            </Button>
          )}
        </div>
      )}
      <p role="status" aria-atomic="true" className={progress ? 'panel-note' : 'sr-only'}>{progress}</p>
      {notice && <p ref={noticeLine} tabIndex={-1} role="status" className="panel-note community-notice">{notice}</p>}
      {!data && !error && !busy && <p role="status">Loading community controls…</p>}

      {data && draft && (
        <fieldset disabled={demo} className="community-readonly contents" aria-busy={busy}>
          {data.killSwitch && <p role="status">Community planning is paused by the deployment kill switch.</p>}
          {policyDirty && (
            <div className="community-draft-note community-note">
              <p role="status">Unsaved settings changes. Save or discard before running checks.</p>
              <div className="community-actions">
                {view !== 'settings' && <Button size="sm" onClick={() => changeView('settings')}>Return to unsaved settings</Button>}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setDraft(data.policy);
                    setNumberDrafts({});
                    setNotice('Unsaved changes discarded. Saved controls restored.');
                  }}
                >
                  Discard unsaved changes
                </Button>
              </div>
            </div>
          )}

          {view === 'reviews' && (
            <section id="community-reviews" role="tabpanel" aria-labelledby="community-tab-reviews" className="community-view space-y-5">
              {analytics && (
                <div className="community-analytics-panel" aria-label="Operational analytics">
                  <div className="community-analytics-header">
                    <div>
                      <h3 className="text-sm font-semibold">Operational analytics</h3>
                      <p className="panel-note">
                        Last {analytics.days} days · {analytics.totalDrafts} total drafts ({analytics.autoSentDrafts} guardrailed auto-sent)
                      </p>
                    </div>
                    <div className="community-actions">
                      <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                        Window
                        <select
                          className="community-tone"
                          aria-label="Analytics timeframe"
                          value={analyticsDays}
                          onChange={(e) => void handleAnalyticsDaysChange(Number(e.target.value))}
                        >
                          <option value={7}>7 days</option>
                          <option value={30}>30 days</option>
                          <option value={90}>90 days</option>
                        </select>
                      </label>
                    </div>
                  </div>
                  <div className="community-analytics-grid">
                    <div className="community-metric-card">
                      <span className="community-metric-label">Draft outcomes</span>
                      <span className="community-metric-value">
                        {analytics.sentDrafts} sent · {analytics.editedDrafts} edited · {analytics.rejectedDrafts} rejected
                      </span>
                      <span className="community-metric-sub">
                        Edit rate {analytics.editRate.toFixed(1)}% · Reject rate {analytics.rejectRate.toFixed(1)}%
                      </span>
                    </div>
                    <div className="community-metric-card">
                      <span className="community-metric-label">ULO reply rate</span>
                      <span className="community-metric-value">{analytics.replyRate.toFixed(1)}%</span>
                      <span className="community-metric-sub">
                        {analytics.pendingDrafts} pending in review queue
                      </span>
                    </div>
                    <div className="community-metric-card">
                      <span className="community-metric-label">Tickets &amp; campaigns</span>
                      <span className="community-metric-value">
                        {analytics.openTickets} open · {analytics.resolvedTickets} resolved
                      </span>
                      <span className="community-metric-sub">
                        Campaigns: {analytics.campaignSent}/{analytics.campaignTotal} sent
                        {analytics.campaignSkipped > 0 ? ` · ${analytics.campaignSkipped} skipped` : ''}
                        {analytics.campaignFailed > 0 ? ` · ${analytics.campaignFailed} failed` : ''}
                      </span>
                    </div>
                    <div className="community-metric-card">
                      <span className="community-metric-label">AI model usage</span>
                      {analytics.modelUsage.length === 0 ? (
                        <span className="community-metric-sub">No model runs recorded yet</span>
                      ) : (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {analytics.modelUsage.map((m) => (
                            <Badge key={m.modelId} variant="muted">
                              {m.modelId}: {m.count}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 ref={reviewHeading} tabIndex={-1} className="community-review-heading text-base font-semibold">
                    Review queue
                  </h3>
                  <p className="panel-note mt-1">
                    Pending AI-drafted check-ins, inbound replies, follow-ups, and escalated tickets. Edit inline and send in one click.
                  </p>
                </div>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform()}>
                  Refresh queue
                </Button>
              </div>

              {pendingDrafts.length === 0 && openTickets.length === 0 && legacyPendingJobs.length === 0 ? (
                <p className="panel-note">No pending drafts or open tickets. Run a check-in sweep or check ULOs to queue new drafts.</p>
              ) : (
                <ul className="community-review-list">
                  {pendingDrafts.map((item, index) => {
                    const currentBody = draftEdits[item.draftId] ?? item.body;
                    const isEdited = currentBody.trim() !== item.body.trim();
                    const clientLint = lintCommunityDraftClient(currentBody, {
                      inboundText: item.inboundPreview ?? '',
                      isWithdrawal: Boolean(item.context?.isWithdrawal),
                      briefIsStale,
                    });
                    const combinedFlags = [...new Set([...item.flags, ...clientLint.flags])];
                    return (
                      <li key={item.draftId} className="community-review-item space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <strong id={`community-draft-${index}`}>
                              {item.licenseAlias ?? maskLicenseId(item.licenseId)}
                            </strong>
                            <span className="font-mono text-xs text-[var(--text-muted)]">
                              {maskLicenseId(item.licenseId)}
                            </span>
                            <Badge variant="info">{reason(item.kind)}</Badge>
                            {item.modelId && <Badge variant="muted">{item.modelId}</Badge>}
                            {briefIsStale || combinedFlags.includes('brief_stale') ? (
                              <Badge variant="warning">Brief stale (&gt;3d)</Badge>
                            ) : workflow?.latestBrief ? (
                              <Badge variant="success">Brief current</Badge>
                            ) : null}
                          </div>
                          <span className="text-xs text-[var(--text-muted)]">{formatTimestamp(item.createdAt)}</span>
                        </div>

                        {item.inboundPreview && (
                          <div className="community-inbound-preview">
                            <span className="block text-xs font-medium text-[var(--text-strong)]">Inbound from ULO</span>
                            {item.inboundPreview}
                          </div>
                        )}

                        <div className="space-y-2">
                          <label className="community-broadcast-label" htmlFor={`draft-editor-${item.draftId}`}>
                            Draft reply
                          </label>
                          <textarea
                            id={`draft-editor-${item.draftId}`}
                            className="community-tone community-broadcast-copy"
                            rows={4}
                            maxLength={2000}
                            value={currentBody}
                            onChange={(e) => {
                              const next = e.target.value;
                              setDraftEdits((prev) => ({ ...prev, [item.draftId]: next }));
                            }}
                          />
                          <div className="community-draft-meta">
                            <span>
                              {currentBody.length} chars · {clientLint.sentenceCount} {clientLint.sentenceCount === 1 ? 'sentence' : 'sentences'}
                            </span>
                            {isEdited && <span>Modified from AI draft</span>}
                          </div>
                          {combinedFlags.length > 0 && (
                            <div className="community-lint-list" role="status" aria-label="Draft lint warnings">
                              {combinedFlags.map((flag) => (
                                <Badge key={flag} variant={flag === 'sergs_call' ? 'warning' : 'muted'}>
                                  {lintLabel(flag)}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="community-actions">
                          {isEdited ? (
                            <>
                              <Button
                                size="sm"
                                disabled={busy || dirty || !currentBody.trim()}
                                aria-describedby={`community-draft-${index}`}
                                onClick={() => void handleDecideDraft(item, 'edit')}
                              >
                                Save Edit &amp; Send
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() =>
                                  setDraftEdits((prev) => {
                                    const { [item.draftId]: _, ...rest } = prev;
                                    return rest;
                                  })
                                }
                              >
                                Reset edit
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="sm"
                              disabled={busy || dirty}
                              aria-describedby={`community-draft-${index}`}
                              onClick={() => void handleDecideDraft(item, 'approve')}
                            >
                              Approve &amp; Send
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || dirty}
                            aria-describedby={`community-draft-${index}`}
                            onClick={() => void handleDecideDraft(item, 'reject')}
                          >
                            Reject
                          </Button>
                        </div>
                      </li>
                    );
                  })}

                  {openTickets.map((ticket, index) => (
                    <li key={ticket.ticketId} className="community-review-item space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong id={`community-review-ticket-${index}`}>
                            Escalated ticket · {maskLicenseId(ticket.licenseId)}
                          </strong>
                          <Badge variant="warning">{reason(ticket.triggerCode)}</Badge>
                        </div>
                        <span className="text-xs text-[var(--text-muted)]">{formatTimestamp(ticket.createdAt)}</span>
                      </div>
                      <p className="text-sm">{ticket.summary}</p>
                      <div className="community-actions">
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleTicketAction(ticket, 'resolve')}
                        >
                          Resolve ticket
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void handleTicketAction(ticket, 'hand_back')}
                        >
                          Hand back to AI
                        </Button>
                      </div>
                    </li>
                  ))}

                  {pendingDrafts.length === 0 &&
                    legacyPendingJobs.map((j, index) => (
                      <li key={j.jobId} className="community-review-item space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong id={`community-review-${index}`}>{j.alias ?? maskLicenseId(j.licenseId)}</strong>
                          <Badge variant="warning">Awaiting review</Badge>
                        </div>
                        <p className="panel-note">{reason(j.reason)}</p>
                        {j.body && <blockquote className="text-sm">{j.body}</blockquote>}
                        <div className="community-actions">
                          <Button
                            size="sm"
                            disabled={busy || dirty}
                            onClick={() => void perform({ action: 'review', jobId: j.jobId, revision: j.revision, decision: 'approve' })}
                          >
                            Approve &amp; Send
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || dirty}
                            onClick={() => void perform({ action: 'review', jobId: j.jobId, revision: j.revision, decision: 'reject' })}
                          >
                            Reject
                          </Button>
                        </div>
                      </li>
                    ))}
                </ul>
              )}

              {decidedDrafts.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-sm">Recent decisions ({decidedDrafts.length})</summary>
                  <ul className="community-review-list mt-2">
                    {decidedDrafts.slice(0, 20).map((item) => (
                      <li key={item.draftId} className="community-review-item space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <strong>{item.licenseAlias ?? maskLicenseId(item.licenseId)}</strong>
                            <Badge variant={item.state === 'sent' || item.state === 'approved' || item.state === 'edited' ? 'success' : item.state === 'failed' ? 'warning' : 'muted'}>
                              {reason(item.state)}
                            </Badge>
                            <Badge variant="muted">{reason(item.kind)}</Badge>
                          </div>
                          <span className="text-xs text-[var(--text-muted)]">{formatTimestamp(item.decidedAt ?? item.updatedAt)}</span>
                        </div>
                        <p className="panel-note">{item.body}</p>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}

          {view === 'broadcast' && (
            <section id="community-broadcast" role="tabpanel" aria-labelledby="community-tab-broadcast" className="community-view space-y-6">
              <div className="space-y-4">
                <div>
                  <h3 className="text-base font-semibold">Segmented broadcast campaigns</h3>
                  <p className="panel-note mt-1">
                    Send targeted updates to a ULO segment using exact reusable copy or AI-adapted copy, with live progress and pause/resume controls.
                  </p>
                </div>

                <form className="space-y-4" onSubmit={(e) => void handleCreateCampaign(e)}>
                  <fieldset disabled={busy} className="space-y-4">
                    <legend className="sr-only">Create segmented campaign</legend>
                    <div className="community-fields community-fields-3">
                      <label>
                        Campaign title
                        <Input
                          value={campTitle}
                          maxLength={120}
                          required
                          placeholder="e.g. Android v2.4.1 update"
                          onChange={(e) => setCampTitle(e.target.value)}
                        />
                      </label>
                      <label>
                        Target segment
                        <select
                          className="community-tone"
                          value={campSegment}
                          onChange={(e) => setCampSegment(e.target.value as CommunityCampaignSegmentType)}
                        >
                          {Object.entries(SEGMENT_LABELS).map(([key, label]) => (
                            <option key={key} value={key}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Copy mode
                        <select
                          className="community-tone"
                          value={campCopyMode}
                          onChange={(e) => setCampCopyMode(e.target.value as CommunityCampaignCopyMode)}
                        >
                          <option value="reusable">Reusable Exact</option>
                          <option value="ai_adapted" disabled>AI-Adapted (needs copy approval, unavailable)</option>
                        </select>
                      </label>
                    </div>

                    {campSegment === 'license_group' && (
                      <div className="community-fields">
                        <label>
                          License group name
                          <Input
                            value={campGroup}
                            maxLength={80}
                            required
                            placeholder="Enter license group"
                            onChange={(e) => setCampGroup(e.target.value)}
                          />
                        </label>
                      </div>
                    )}

                    <label className="community-broadcast-label" htmlFor="community-campaign-template">
                      {campCopyMode === 'reusable' ? 'Exact message template (supports {{license_name}})' : 'Campaign guidance / base message'}
                    </label>
                    <textarea
                      id="community-campaign-template"
                      className="community-tone community-broadcast-copy"
                      rows={4}
                      maxLength={1200}
                      required
                      value={campTemplate}
                      onChange={(e) => setCampTemplate(e.target.value)}
                    />
                    <div className="community-actions">
                      <Button size="sm" type="submit" disabled={busy || !campTitle.trim() || !campTemplate.trim()}>
                        Launch segmented campaign
                      </Button>
                    </div>
                  </fieldset>
                </form>

                {(workflow?.campaigns ?? []).length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-sm font-semibold">Active &amp; recent campaigns</h4>
                    {(workflow?.campaigns ?? []).map((camp) => {
                      const processed = camp.sentCount + camp.skippedCount + camp.failedCount;
                      const pct = camp.totalCount > 0 ? Math.round((processed / camp.totalCount) * 100) : 0;
                      const segType = camp.segment?.type ?? 'all_eligible';
                      return (
                        <div key={camp.campaignId} className="community-campaign-card">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <strong>{camp.title}</strong>
                              <Badge variant={camp.state === 'completed' ? 'success' : camp.state === 'running' ? 'info' : camp.state === 'failed' || camp.state === 'paused_reconnect' ? 'warning' : 'muted'}>
                                {camp.state.replaceAll('_', ' ')}
                              </Badge>
                              <Badge variant="muted">{SEGMENT_LABELS[segType] ?? segType}</Badge>
                              <Badge variant="muted">{camp.copyMode === 'reusable' ? 'Reusable Exact' : 'AI-Adapted'}</Badge>
                            </div>
                            <div className="community-actions">
                              {camp.state === 'draft' && (
                                <Button size="sm" disabled={busy || camp.totalCount === 0} onClick={() => void handleCampaignControl(camp.campaignId, 'start')}>
                                  Confirm &amp; send to {camp.totalCount}
                                </Button>
                              )}
                              {camp.state === 'running' && (
                                <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleCampaignControl(camp.campaignId, 'pause')}>
                                  Pause
                                </Button>
                              )}
                              {(camp.state === 'paused' || camp.state === 'paused_reconnect') && (
                                <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleCampaignControl(camp.campaignId, 'resume')}>
                                  Resume
                                </Button>
                              )}
                            </div>
                          </div>
                          <Progress value={pct} aria-label={`${camp.title} progress`} />
                          <p className="panel-note">
                            {camp.sentCount} sent · {camp.skippedCount} skipped · {camp.failedCount} failed of {camp.totalCount} total ({pct}%)
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="community-group">
                <h3 className="community-group-title">Reusable wording (check-in defaults)</h3>
                <p className="panel-note">
                  Approve reusable wording once for a welcome, engaged check-in, or useful follow-up using {'{{license_name}}'} personalization.
                </p>
                <form
                  className="space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (data && broadcastDraft && !policyDirty) {
                      void perform({ action: 'broadcast', revision: data.revision, broadcast: broadcastDraft });
                    }
                  }}
                >
                  <fieldset disabled={busy} className="space-y-4">
                    <legend className="sr-only">Reusable broadcast wording</legend>
                    <div className="community-fields">
                      <label>
                        Use this message for
                        <select
                          className="community-tone"
                          value={broadcastDraft?.category ?? 'welcome'}
                          onChange={(event) => {
                            setNotice(null);
                            setBroadcastDraft({
                              template: broadcastDraft?.template ?? '',
                              category: event.target.value as CommunityBroadcast['category'],
                            });
                          }}
                        >
                          <option value="welcome">New enrollment welcome</option>
                          <option value="check_in">Engaged check-in</option>
                          <option value="useful_followup">One useful follow-up</option>
                        </select>
                      </label>
                    </div>
                    <label className="community-broadcast-label" htmlFor="community-broadcast-copy">Reusable message</label>
                    <textarea
                      id="community-broadcast-copy"
                      className="community-tone community-broadcast-copy"
                      rows={5}
                      maxLength={1200}
                      required
                      value={broadcastDraft?.template ?? ''}
                      onChange={(event) => {
                        setNotice(null);
                        setBroadcastDraft({
                          category: broadcastDraft?.category ?? 'welcome',
                          template: event.target.value,
                        });
                      }}
                      aria-describedby="community-broadcast-help"
                    />
                    <p id="community-broadcast-help" className="panel-note">
                      Use {'{{license_name}}'} to insert the license’s current name (up to four times).
                    </p>
                    {broadcastDraft?.template && (
                      <div className="space-y-2">
                        <h4 className="text-sm font-medium">Example preview</h4>
                        <blockquote className="community-broadcast-example text-sm">
                          {broadcastDraft.template.replaceAll('{{license_name}}', 'Example node')}
                        </blockquote>
                      </div>
                    )}
                    <div className="community-actions">
                      <Button size="sm" type="submit" disabled={busy || policyDirty || !broadcastDirty || !broadcastDraft?.template.trim()}>
                        Approve reusable broadcast
                      </Button>
                      {data.policy.broadcast && (
                        <Button size="sm" variant="outline" disabled={busy || policyDirty} onClick={() => void perform({ action: 'broadcast', revision: data.revision, broadcast: null })}>
                          Use standard wording
                        </Button>
                      )}
                      {broadcastDirty && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setBroadcastDraft(data.policy.broadcast)}>
                          Discard broadcast changes
                        </Button>
                      )}
                    </div>
                  </fieldset>
                </form>
              </div>
            </section>
          )}

          {view === 'recipients' && (
            <section id="community-recipients" role="tabpanel" aria-labelledby="community-tab-recipients" className="community-view space-y-6">
              <div className="space-y-3">
                <h3 className="text-base font-semibold">Tickets &amp; escalations</h3>
                {(workflow?.tickets ?? []).length === 0 ? (
                  <p className="panel-note">No escalated tickets. Issues requiring Serg’s Call or manual intervention appear here.</p>
                ) : (
                  <ul className="community-review-list">
                    {(workflow?.tickets ?? []).map((ticket) => (
                      <li key={ticket.ticketId} className="community-review-item space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <strong>{maskLicenseId(ticket.licenseId)}</strong>
                            <Badge variant={ticket.state === 'open' ? 'warning' : 'success'}>{ticket.state.replaceAll('_', ' ')}</Badge>
                            <Badge variant="muted">{reason(ticket.triggerCode)}</Badge>
                          </div>
                          <span className="text-xs text-[var(--text-muted)]">{formatTimestamp(ticket.createdAt)}</span>
                        </div>
                        <p className="text-sm">{ticket.summary}</p>
                        {ticket.state === 'open' && (
                          <div className="community-actions">
                            <Input
                              aria-label="Resolution note"
                              placeholder="Optional resolution note"
                              value={ticketNotes[ticket.ticketId] ?? ''}
                              onChange={(e) => setTicketNotes((prev) => ({ ...prev, [ticket.ticketId]: e.target.value }))}
                              className="max-w-xs"
                            />
                            <Button size="sm" disabled={busy} onClick={() => void handleTicketAction(ticket, 'resolve')}>
                              Resolve
                            </Button>
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleTicketAction(ticket, 'hand_back')}>
                              Hand back to AI
                            </Button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-3">
                <h3 className="text-base font-semibold">ULO directory &amp; operator notes</h3>
                <p className="panel-note">
                  Search enrolled ULOs by contact ID, masked license, alias, or note. Inspect draft/ticket counts, mute/STOP/cooldown state, and save persistent operator notes.
                </p>

                <form className="community-directory-search" onSubmit={(e) => void handleDirectorySearch(e)}>
                  <Input
                    type="search"
                    aria-label="Search ULO directory"
                    placeholder="Search by contact ID, license, alias, tag, or note…"
                    value={directorySearch}
                    onChange={(e) => setDirectorySearch(e.target.value)}
                  />
                  <Button size="sm" type="submit" disabled={busy}>
                    Search directory
                  </Button>
                  {directorySearch && (
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setDirectorySearch('');
                        if (demo) {
                          setDirectory(DEMO_ULO_DIRECTORY);
                        } else {
                          void runBusyAction('Loading ULO directory…', async (signal) => {
                            const entries = await fetchUloDirectory(undefined, signal);
                            if (!signal.aborted) setDirectory(entries);
                          });
                        }
                      }}
                    >
                      Clear
                    </Button>
                  )}
                </form>

                {directory && directory.length === 0 ? (
                  <p className="panel-note">No ULOs match your search.</p>
                ) : directory && directory.length > 0 ? (
                  <ul className="community-review-list" aria-label="Searchable ULO directory">
                    {directory.map((entry) => {
                      const noteVal = directoryNotes[entry.contactId] ?? entry.note;
                      const tagsVal = directoryTags[entry.contactId] ?? entry.tags.join(', ');
                      const noteDirty =
                        noteVal.trim() !== entry.note.trim() ||
                        tagsVal.trim() !== entry.tags.join(', ').trim();
                      return (
                        <li key={entry.contactId} className="community-review-item space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <strong>{entry.aliases[0] ?? 'Unnamed ULO'}</strong>
                              <span className="font-mono text-xs text-[var(--text-muted)]" title={entry.contactId}>
                                {entry.contactId.slice(0, 12)}…
                              </span>
                              {entry.licenseIds.map((lic) => (
                                <Badge key={lic} variant="muted">
                                  {maskLicenseId(lic)}
                                </Badge>
                              ))}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="info">
                                {entry.draftCount} drafts · {entry.sentCount} sent
                              </Badge>
                              <Badge variant={entry.openTicketCount > 0 ? 'warning' : 'muted'}>
                                {entry.openTicketCount} open / {entry.totalTicketCount} tickets
                              </Badge>
                              {entry.muted && <Badge variant="warning">Muted</Badge>}
                              {entry.optedOut && <Badge variant="warning">STOP (Opt-out)</Badge>}
                              {entry.supportHold && <Badge variant="warning">Support hold</Badge>}
                              {entry.cooldownUntil && (
                                <Badge variant="muted">
                                  Cooldown until {new Date(entry.cooldownUntil).toLocaleDateString()}
                                </Badge>
                              )}
                            </div>
                          </div>

                          <div className="community-directory-note-form">
                            <label className="community-field">
                              Operator note
                              <Input
                                aria-label={`Operator note for ${entry.contactId}`}
                                placeholder="Add context, hardware notes, or follow-up reminders…"
                                maxLength={1000}
                                value={noteVal}
                                onChange={(e) =>
                                  setDirectoryNotes((prev) => ({ ...prev, [entry.contactId]: e.target.value }))
                                }
                              />
                            </label>
                            <label className="community-field">
                              Tags (comma-separated)
                              <Input
                                aria-label={`Tags for ${entry.contactId}`}
                                placeholder="e.g. apac, early-operator"
                                maxLength={240}
                                value={tagsVal}
                                onChange={(e) =>
                                  setDirectoryTags((prev) => ({ ...prev, [entry.contactId]: e.target.value }))
                                }
                              />
                            </label>
                            <Button
                              size="sm"
                              type="button"
                              variant={noteDirty ? 'default' : 'outline'}
                              disabled={busy || demo || !noteDirty}
                              onClick={() => void handleSaveUloNote(entry)}
                            >
                              Save note
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}

                <div className="community-actions">
                  <Button size="sm" variant={audience ? 'outline' : 'default'} disabled={busy || dirty} onClick={() => void loadAudience(null)}>
                    Load eligible audience page
                  </Button>
                  {pendingReviewCount > 0 && (
                    <Button size="sm" variant="outline" onClick={() => changeView('reviews')}>
                      Open review queue ({pendingReviewCount})
                    </Button>
                  )}
                </div>

                {audience && (
                  <section className="space-y-3" aria-label="ULO directory page">
                    <p role="status" className="panel-note">
                      Showing {audience.checked} of {audience.total} bound, leased ULOs ({audience.recipients.length} eligible, {audience.excluded.length} protected/excluded).
                    </p>
                    <Button size="sm" disabled={busy || dirty || !audience.recipients.length} onClick={() => void preparePage()}>
                      Prepare check-ins for this page
                    </Button>
                    <ul className="community-review-list">
                      {audience.recipients.map((r, index) => {
                        const matchingJob = data.jobs.find((j) => j.licenseId === r.licenseId);
                        return (
                          <li key={r.licenseId}>
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <strong id={`community-recipient-${index}`}>{r.alias ?? 'Unnamed license'}</strong>
                                <span className="font-mono text-xs text-[var(--text-muted)]">{maskLicenseId(r.licenseId)}</span>
                                {matchingJob && <Badge variant="muted">{reason(matchingJob.reason)}</Badge>}
                                {matchingJob?.nextEligibleAt && (
                                  <Badge variant="muted">Cooldown until {new Date(matchingJob.nextEligibleAt).toLocaleDateString()}</Badge>
                                )}
                              </div>
                            </div>
                            <div className="community-actions">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy || dirty}
                                aria-describedby={`community-recipient-${index}`}
                                onClick={() => void perform({ action: 'preview', licenseId: r.licenseId })}
                              >
                                Check &amp; draft
                              </Button>
                              {matchingJob && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => void perform({ action: 'mute', contactId: matchingJob.contactId, muted: matchingJob.reason !== 'RECIPIENT_MUTED' })}
                                >
                                  {matchingJob.reason === 'RECIPIENT_MUTED' ? 'Resume planning' : 'Mute ULO'}
                                </Button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                      {audience.excluded.map((r) => (
                        <li key={r.licenseId}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span>{r.alias ?? 'Unnamed license'}</span>
                            <span className="font-mono text-xs text-[var(--text-muted)]">{maskLicenseId(r.licenseId)}</span>
                          </div>
                          <Badge variant={r.reason === 'OPEN_SUPPORT_ISSUE' || r.reason === 'PROVIDER_OPT_OUT' ? 'warning' : 'muted'}>
                            {reason(r.reason)}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                    <div className="community-actions">
                      {(cursor || audience.nextCursor) && <p className="panel-note" aria-live="polite">Page {pageNo}</p>}
                      {cursor && <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadAudience(null)}>First page</Button>}
                      {audience.nextCursor && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadAudience(audience.nextCursor, pageNo + 1)}>
                          Next page
                        </Button>
                      )}
                    </div>
                  </section>
                )}
              </div>
            </section>
          )}

          {view === 'settings' && (
            <section id="community-settings" role="tabpanel" aria-labelledby="community-tab-settings" className="community-view space-y-6">
              <div className="space-y-4">
                <div>
                  <h3 className="text-base font-semibold">3-Tier Autonomy Controls</h3>
                  <p className="panel-note mt-1">
                    Configure how much autonomy Community Manager has per message category.
                  </p>
                </div>
                <div className="community-autonomy-callout" role="note">
                  <strong>Safety default:</strong> Review Everything is the default; Guardrailed Auto-Send only sends drafts that pass all lint &amp; grounding checks (no Serg&apos;s Call triggers, no stale brief, no lint flags). Broadcasts always require explicit confirmation.
                </div>
                <form className="space-y-4" onSubmit={(e) => void handleSaveAutonomy(e)}>
                  <fieldset disabled={busy} className="space-y-4">
                    <legend className="sr-only">Per-category autonomy settings</legend>
                    <div className="community-fields community-fields-4">
                      <label>
                        Welcomes
                        <select
                          className="community-tone"
                          value={autonomyDraft.welcomesMode}
                          onChange={(e) =>
                            setAutonomyDraft((prev) => ({
                              ...prev,
                              welcomesMode: e.target.value as CommunityAutonomyTier,
                            }))
                          }
                        >
                          {(Object.entries(AUTONOMY_TIER_LABELS) as [CommunityAutonomyTier, string][]).map(([val, label]) => (
                            <option key={val} value={val}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Periodic Check-Ins
                        <select
                          className="community-tone"
                          value={autonomyDraft.checkinsMode}
                          onChange={(e) =>
                            setAutonomyDraft((prev) => ({
                              ...prev,
                              checkinsMode: e.target.value as CommunityAutonomyTier,
                            }))
                          }
                        >
                          {(Object.entries(AUTONOMY_TIER_LABELS) as [CommunityAutonomyTier, string][]).map(([val, label]) => (
                            <option key={val} value={val}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Inbound Replies
                        <select
                          className="community-tone"
                          value={autonomyDraft.repliesMode}
                          onChange={(e) =>
                            setAutonomyDraft((prev) => ({
                              ...prev,
                              repliesMode: e.target.value as CommunityAutonomyTier,
                            }))
                          }
                        >
                          {(Object.entries(AUTONOMY_TIER_LABELS) as [CommunityAutonomyTier, string][]).map(([val, label]) => (
                            <option key={val} value={val}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Broadcasts (capped)
                        <select
                          className="community-tone"
                          value={autonomyDraft.broadcastsMode}
                          onChange={(e) =>
                            setAutonomyDraft((prev) => ({
                              ...prev,
                              broadcastsMode: e.target.value as CommunityBroadcastAutonomyMode,
                            }))
                          }
                        >
                          <option value="review">Review Everything</option>
                          <option value="confirm">Explicit Confirm Required</option>
                        </select>
                      </label>
                    </div>
                    <div className="community-fields">
                      <label>
                        Daily auto-send cap (0–100)
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={100}
                          value={String(autonomyDraft.dailyAutoCap)}
                          onChange={(e) => {
                            const parsed = Number.parseInt(e.target.value, 10);
                            setAutonomyDraft((prev) => ({
                              ...prev,
                              dailyAutoCap: Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0,
                            }));
                          }}
                        />
                      </label>
                    </div>
                    <div className="community-actions">
                      <Button size="sm" type="submit" disabled={busy || !autonomyDirty}>
                        Save autonomy controls
                      </Button>
                      {autonomyDirty && (
                        <Button
                          size="sm"
                          type="button"
                          variant="outline"
                          disabled={busy}
                          onClick={() => setAutonomyDraft(autonomy)}
                        >
                          Discard autonomy changes
                        </Button>
                      )}
                    </div>
                  </fieldset>
                </form>
              </div>

              <div>
                <h3 className="text-base font-semibold">Cadence and protections</h3>
                <p className="panel-note mt-1">
                  Choose the tone, timing, and limits for this account.
                </p>
                <form className="mt-4 space-y-6" noValidate onSubmit={save}>
                  <fieldset disabled={busy} className="space-y-6">
                    <legend className="sr-only">Community controls</legend>
                    <div className="community-toggles">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={draft.enabled} onChange={(e) => edit({ enabled: e.target.checked })} />
                        Enable for all my enrolled ULOs
                      </label>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={draft.paused} onChange={(e) => edit({ paused: e.target.checked })} />
                        Pause community planning
                      </label>
                      <label className="community-field community-toggles-tone">
                        Message tone
                        <select className="community-tone" value={draft.tone} onChange={(e) => edit({ tone: e.target.value as CommunityPolicy['tone'] })}>
                          <option value="neutral">Neutral and helpful</option>
                          <option value="warm">Warm and helpful</option>
                          <option value="concise">Concise and direct</option>
                        </select>
                      </label>
                    </div>

                    <div className="community-group">
                      <h4 className="community-group-title">Timing</h4>
                      <div className="community-fields community-fields-3">
                        <label>Timezone<Input value={draft.timezone} maxLength={80} required onChange={(e) => edit({ timezone: e.target.value })} /></label>
                        <label>Quiet hours start<Input type="time" value={draft.quietStart} required onChange={(e) => edit({ quietStart: e.target.value })} /></label>
                        <label>Quiet hours end<Input type="time" value={draft.quietEnd} required onChange={(e) => edit({ quietEnd: e.target.value })} /></label>
                      </div>
                      <fieldset>
                        <legend className="mb-2 text-sm">Days for community check-ins</legend>
                        <div className="flex flex-wrap gap-3 text-sm">
                          {DAYS.map((day, i) => (
                            <label key={day} className="flex items-center gap-1">
                              <input
                                type="checkbox"
                                checked={draft.weekdays.includes(i)}
                                onChange={(e) =>
                                  edit({
                                    weekdays: e.target.checked
                                      ? [...draft.weekdays, i].sort()
                                      : draft.weekdays.filter((v) => v !== i),
                                  })
                                }
                              />
                              {day}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      <div className="community-fields community-fields-3">
                        {NUMBER_FIELDS.filter((field) => field[4] === 'timing').map((field) => numberField(draft, field))}
                      </div>
                    </div>

                    <div className="community-group">
                      <h4 className="community-group-title">Limits</h4>
                      <div className="community-fields community-fields-4">
                        {NUMBER_FIELDS.filter((field) => field[4] === 'limits').map((field) => numberField(draft, field))}
                      </div>
                    </div>

                    <div className="community-actions">
                      <Button size="sm" type="submit" disabled={busy || draft.weekdays.length === 0}>
                        Save community controls
                      </Button>
                    </div>
                  </fieldset>
                </form>
              </div>

              <div className="community-integrations-grid">
                <Card>
                  <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle>Daily Unetwork Brief (Telegram Sync)</CardTitle>
                      {workflow?.latestBrief ? (
                        <Badge variant={briefIsStale ? 'warning' : 'success'}>
                          {briefIsStale ? 'Stale (>3d)' : 'Synced'}
                        </Badge>
                      ) : (
                        <Badge variant="muted">Not synced</Badge>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {workflow?.latestBrief ? (
                      <div className="space-y-1 text-sm">
                        <p className="font-medium">{workflow.latestBrief.title || 'Untitled brief'}</p>
                        <p className="panel-note">
                          Source: {workflow.latestBrief.source} · Synced {formatTimestamp(workflow.latestBrief.syncedAt)} · Published {formatTimestamp(workflow.latestBrief.publishedAt)}
                        </p>
                      </div>
                    ) : (
                      <p className="panel-note">No Daily Unetwork Brief synced yet. GrokBot can push Telegram updates or you can paste one manually below.</p>
                    )}

                    <form className="space-y-3" onSubmit={(e) => void handleSaveBrief(e)}>
                      <label className="community-field">
                        Brief title
                        <Input value={briefTitle} maxLength={160} placeholder="Daily Unetwork Brief" onChange={(e) => setBriefTitle(e.target.value)} />
                      </label>
                      <label className="community-field">
                        Brief summary
                        <textarea
                          className="community-tone community-broadcast-copy"
                          rows={4}
                          maxLength={4000}
                          required
                          value={briefBody}
                          onChange={(e) => setBriefBody(e.target.value)}
                        />
                      </label>
                      <Button size="sm" type="submit" variant="outline" disabled={busy || !briefBody.trim()}>
                        Save manual brief
                      </Button>
                    </form>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle>GrokBot Approval Webhook</CardTitle>
                      <Badge variant={webhookEnabled ? 'success' : 'muted'}>
                        {webhookEnabled ? 'Enabled' : 'Disabled'}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <p className="panel-note">
                      Receive signed HMAC-SHA256 approval cards in GrokBot whenever a draft or escalated ticket needs your decision.
                    </p>
                    <form className="space-y-3" onSubmit={(e) => void handleSaveWebhook(e)}>
                      <label className="community-field">
                        Webhook URL
                        <Input
                          type="url"
                          value={webhookUrl}
                          placeholder="https://grokbot.example.com/hooks/community"
                          onChange={(e) => setWebhookUrl(e.target.value)}
                        />
                      </label>
                      <label className="flex items-center gap-3 text-sm">
                        <Switch
                          checked={webhookEnabled}
                          onChange={(e) => setWebhookEnabled(e.target.checked)}
                          aria-label="Enable GrokBot approval webhook"
                        />
                        Send pending drafts and tickets to GrokBot
                      </label>
                      <div className="community-actions">
                        <Button size="sm" type="submit" disabled={busy || !webhookUrl.trim()}>
                          Save webhook
                        </Button>
                        <Button size="sm" type="button" variant="outline" disabled={busy || !webhookUrl.trim()} onClick={() => void handleTestWebhook()}>
                          Send Test Card
                        </Button>
                      </div>
                    </form>
                  </CardContent>
                </Card>
              </div>
            </section>
          )}
        </fieldset>
      )}
    </section>
  );
}
