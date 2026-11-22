import type { CommunityAudience, CommunityStatus } from './broadcast-community';

/**
 * Client-side example data for the public demo of Community Manager. It is
 * never sent anywhere and the demo makes no Community Manager API calls: a
 * live account is needed to read or change real reviews, recipients and
 * settings.
 */
const hex = (seed: string) => seed.repeat(64).slice(0, 64);
const HOUR = 3_600_000;
const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();

const REVISION = '00000000-0000-4000-8000-000000000000';

export const DEMO_COMMUNITY_STATUS: CommunityStatus = {
  executorAvailable: false,
  generationAvailable: false,
  revision: REVISION,
  mode: 'human_review',
  killSwitch: false,
  liveDispatchEnabled: false,
  unreadReviews: 2,
  metrics: {},
  policy: {
    broadcast: null,
    tone: 'warm',
    enabled: true,
    paused: false,
    timezone: 'America/New_York',
    weekdays: [1, 2, 3, 4, 5],
    quietStart: '21:00',
    quietEnd: '08:00',
    cadenceDays: 14,
    followupDays: 7,
    secondPauseDays: 30,
    sharedCooldownHours: 72,
    perRecipientWeek: 1,
    dailyLimit: 10,
    cumulativeLimit: 50,
    inferenceDailyMicroUsd: 0,
    inferenceCumulativeMicroUsd: 0,
    knowledgeVersion: 'community-help-v1',
  },
  templates: {
    welcome: 'Welcome aboard. Your node is enrolled and we are glad to have it on the network. If anything about setup is unclear, reply here and we will help.',
    check_in: 'Checking in on your node. It has been active recently, so this is a good moment to ask if there is anything we can make easier.',
    useful_followup: 'Following up on our earlier note. If a setup step or a dashboard figure is still unclear, reply with the details and we will point you to the right guidance.',
  },
  jobs: [
    {
      jobId: hex('a'), revision: REVISION, contactId: hex('1'), state: 'review', reason: 'NEW_ENROLLMENT',
      licenseId: 'demo-license-0001', alias: 'Frankfurt edge 01', category: 'welcome',
      body: 'Welcome aboard, Frankfurt edge 01. Your node is enrolled and we are glad to have it on the network. If anything about setup is unclear, reply here and we will help.',
      createdAt: iso(5), nextEligibleAt: null, observedAt: iso(5), knowledgeVersion: 'community-help-v1', provenance: null, liveDispatchEnabled: false,
    },
    {
      jobId: hex('b'), revision: REVISION, contactId: hex('2'), state: 'review', reason: 'ENGAGED_CHECK_IN_DUE',
      licenseId: 'demo-license-0002', alias: 'Singapore relay 04', category: 'check_in',
      body: 'Checking in on Singapore relay 04. It has been active recently, so this is a good moment to ask if there is anything we can make easier.',
      createdAt: iso(20), nextEligibleAt: null, observedAt: iso(20), knowledgeVersion: 'community-help-v1', provenance: null, liveDispatchEnabled: false,
    },
    {
      jobId: hex('c'), revision: REVISION, contactId: hex('3'), state: 'suppressed', reason: 'SHARED_CONTACT_COOLDOWN',
      licenseId: 'demo-license-0003', alias: 'Toronto node 07', category: null, body: null,
      createdAt: iso(30), nextEligibleAt: new Date(Date.now() + 40 * HOUR).toISOString(), observedAt: iso(30), knowledgeVersion: null, provenance: null, liveDispatchEnabled: false,
    },
  ],
};

export const DEMO_COMMUNITY_AUDIENCE: CommunityAudience = {
  checked: 4,
  total: 4,
  unresolved: 0,
  nextCursor: null,
  recipients: [
    { licenseId: 'demo-license-0001', alias: 'Frankfurt edge 01' },
    { licenseId: 'demo-license-0002', alias: 'Singapore relay 04' },
    { licenseId: 'demo-license-0003', alias: 'Toronto node 07' },
  ],
  excluded: [{ licenseId: 'demo-license-0004', alias: 'Austin node 02', reason: 'PROVIDER_OPT_OUT' }],
};
