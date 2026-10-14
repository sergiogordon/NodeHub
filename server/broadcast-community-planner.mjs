import { createHash } from 'node:crypto';
import { communitySchedule } from './broadcast-community-policy.mjs';

// Scheduled provider READS also require verified release. An environment flag
// cannot authorize this background work. No cron or Queue resource is added.
export const COMMUNITY_BACKGROUND_ACCEPTED = false;
const idFor = parts => 'work-community-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const terminal = new Set(['completed','paused','failed']);

/** Reuses AUTOMATION_QUEUE: one discovery page OR one recipient per invocation.
 * No model or delivery dependency. Checkpoints are encrypted/CAS-protected and
 * lost replies may only repeat idempotent preview preparation. */
export function createBroadcastCommunityPlanner({ store, community, requireTenantSession, audienceForSession, sendQueue, accepted = false,
  scheduleDelivery, scopedTenant = null, defaultTenant = null, now = Date.now } = {}) {
  async function scheduled() {
    if (!accepted || !store || !sendQueue) return { state:'disabled', queued:0 };
    const cursor = await store.loadRecord('_community_scheduler','plan','tenant-cursor');
    const tenants = scopedTenant ? [scopedTenant] : await store.planTenants(defaultTenant,cursor.value?.after ?? null);
    let queued = 0, unavailable = 0;
    for (const tenantId of tenants) {
      try {
        const session = await requireTenantSession(tenantId);
        await scheduleDelivery?.(session);
        const settings = await community.controls(session);
        const slot = communitySchedule(settings.policy,now());
        if (!settings.policy.enabled || settings.policy.paused || settings.killSwitch || slot.reason) continue;
        // Repeated DST hours share this slot; dates are local to the tenant.
        const id = idFor([tenantId, settings.revision, slot.dayKey, slot.time.slice(0,2)]);
        let plan = await store.loadRecord(tenantId,'plan',id);
        if (!plan.value) {
          plan = await store.saveRecord(tenantId,'plan',id,null,{ state:'queued', cursor:null, recipients:null, nextCursor:null, index:0, checked:0, suppressed:0, reviews:0, failures:0, leaseUntil:0, policyRevision:settings.revision });
        }
        if (!terminal.has(plan.value.state) && plan.value.leaseUntil <= now()) { await sendQueue({workId:id});queued++; }
      } catch (error) {
        // Tenant reconnect, ownership and storage faults cannot wake another
        // tenant or infer consent. Stable codes only, never provider details.
        if (['PROVIDER_SESSION_UNAVAILABLE','SIGN_IN_REQUIRED','COMMUNITY_OWNER_REQUIRED','TENANT_NOT_FOUND','TENANT_SESSION_BINDING_MISMATCH'].includes(error?.code)) unavailable++;
        else if (error?.code !== 'COMMUNITY_STATE_CHANGED') throw error;
      }
    }
    // One tenant per invocation; disconnected tenants advance the cursor so
    // they cannot starve another owner. A competing cron fails CAS safely.
    await store.saveRecord('_community_scheduler','plan','tenant-cursor',cursor.revision,{after:tenants.at(-1)??null});
    return { state:'planned', queued, unavailable };
  }
  async function process(workId) {
    if (!accepted || !store) return {state:'disabled'};
    const plan = await store.findPlan(workId);
    if (!plan || scopedTenant && plan.tenantId!==scopedTenant || terminal.has(plan.value.state)) return {state:'completed'};
    if (plan.value.leaseUntil > now()) return {state:'busy'};
    let claimed;
    try { claimed = await store.saveRecord(plan.tenantId,'plan',workId,plan.revision,{...plan.value,state:'running',leaseUntil:now()+60000}); }
    catch (error) { if (error.code === 'COMMUNITY_STATE_CHANGED') return {state:'busy'};throw error; }
    let value = claimed.value;
    try {
      const session = await requireTenantSession(plan.tenantId);
      const settings = await community.controls(session);
      if (!settings.policy.enabled || settings.policy.paused || settings.killSwitch || settings.revision !== value.policyRevision || communitySchedule(settings.policy,now()).reason) {
        value = {...value,state:'paused'};
      } else if (value.recipients === null) {
        const page = await audienceForSession(session,value.cursor);
        value = {...value,recipients:page.recipients,nextCursor:page.nextCursor,index:0,checked:value.checked+page.checked,failures:value.failures+page.unresolved};
      } else if (value.index < value.recipients.length) {
        try {
          const result = await community.command(session,{action:'preview',licenseId:value.recipients[value.index].licenseId});
          value = {...value,reviews:value.reviews+(result.state==='review'?1:0),suppressed:value.suppressed+(result.state==='suppressed'?1:0)};
        } catch (error) {
          if (['COMMUNITY_STORAGE_UNAVAILABLE','COMMUNITY_STATE_CHANGED'].includes(error.code)) throw error;
          value = {...value,failures:value.failures+1};
        }
        value = {...value,index:value.index+1};
      } else if (value.nextCursor !== null) value = {...value,cursor:value.nextCursor,recipients:null,index:0};
      else value = {...value,state:'completed'};
      if (!terminal.has(value.state)) value = {...value,state:'queued'};
      else value = {...value,recipients:null,cursor:null,nextCursor:null,index:0};
      value = {...value,leaseUntil:0};
      await store.saveRecord(plan.tenantId,'plan',workId,claimed.revision,value);
      return {state:terminal.has(value.state)?'completed':'rescheduled'};
    } catch {
      // No customer write occurred. Release read/planning work for safe Queue
      // retry; any landed preview is protected by its durable input identity.
      await store.saveRecord(plan.tenantId,'plan',workId,claimed.revision,{...claimed.value,state:'queued',leaseUntil:0});
      return {state:'retry',delaySeconds:60};
    }
  }
  return Object.freeze({scheduled,process});
}
