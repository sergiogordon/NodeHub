import { canonicalPlanId, effectivePlanId, getPlanDefinition } from "./entitlements.mjs";
import { TenantDirectoryError } from "./tenant-directory.mjs";
import { createMemoryStripeCheckoutReservationStore } from "./storage/stripe-checkout-reservation-store.mjs";

export const BILLING_STATUS_ROUTE = "/api/billing/status";
export const BILLING_INVOICES_ROUTE = "/api/billing/invoices";
export const BILLING_CHECKOUT_ROUTE = "/api/billing/checkout";
export const BILLING_PORTAL_ROUTE = "/api/billing/portal";

const PRICE_ID = /^price_[A-Za-z0-9]{1,120}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9]{1,120}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{1,120}$/;
const CHECKOUT_SESSION_ID = /^cs_(?:test|live)_[A-Za-z0-9_]{1,120}$/;
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{16,128}$/;
const PORTAL_CONFIGURATION_ID = /^bpc_[A-Za-z0-9]{1,120}$/;
const WEBHOOK_ENDPOINT_ID = /^we_[A-Za-z0-9]{1,120}$/;
const STRIPE_API = "https://api.stripe.com/v1";
const MAX_STRIPE_RESPONSE_BYTES = 1024 * 1024;
const STRIPE_TIMEOUT_MS = 8_000;
const LIVE_ORIGIN = "https://manage.unetworknodes.io";
const LIVE_WEBHOOK_URL = `${LIVE_ORIGIN}/api/billing/webhook`;
const BILLING_EVENTS = Object.freeze([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

export class StripeBillingError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = "StripeBillingError";
    this.code = code;
    this.status = status;
  }
}

function configFromEnv(env = {}) {
  const mode = env.STRIPE_BILLING_MODE === "test" || env.STRIPE_BILLING_MODE === "live" ? env.STRIPE_BILLING_MODE : "disabled";
  const secretKey = typeof env.STRIPE_SECRET_KEY === "string" ? env.STRIPE_SECRET_KEY : "";
  const webhookSecret = typeof env.STRIPE_WEBHOOK_SECRET === "string" ? env.STRIPE_WEBHOOK_SECRET : "";
  const configuredPrice = key => typeof env[key] === "string" && PRICE_ID.test(env[key]) ? env[key] : null;
  const starterPrice = configuredPrice("STRIPE_PRICE_STARTER");
  const legacyOperatorPrice = configuredPrice("STRIPE_PRICE_OPERATOR");
  const proPrice = configuredPrice("STRIPE_PRICE_PRO");
  // Checkout and the portal expose canonical plans only. The legacy Operator
  // Price remains reconciliation-only so existing subscriptions keep their
  // Starter entitlement without allowing old plan IDs in new Checkout requests.
  const prices = new Map([
    ...(starterPrice ? [["starter", starterPrice]] : []),
    ...(proPrice ? [["pro", proPrice]] : []),
  ]);
  const reconciliationEntries = [
    ...(starterPrice ? [["starter", starterPrice]] : []),
    ...(legacyOperatorPrice ? [["starter", legacyOperatorPrice]] : []),
    ...(proPrice ? [["pro", proPrice]] : []),
  ];
  const duplicatePrices = reconciliationEntries.some(([planId, priceId], index) =>
    reconciliationEntries.slice(index + 1).some(([otherPlanId, otherPriceId]) => priceId === otherPriceId && planId !== otherPlanId));
  const reconciliationPrices = new Map(reconciliationEntries.map(([planId, priceId]) => [priceId, planId]));
  const portalConfiguration = typeof env.STRIPE_PORTAL_CONFIGURATION_ID === "string" && PORTAL_CONFIGURATION_ID.test(env.STRIPE_PORTAL_CONFIGURATION_ID)
    ? env.STRIPE_PORTAL_CONFIGURATION_ID
    : null;
  const webhookEndpointId = typeof env.STRIPE_WEBHOOK_ENDPOINT_ID === "string" && WEBHOOK_ENDPOINT_ID.test(env.STRIPE_WEBHOOK_ENDPOINT_ID)
    ? env.STRIPE_WEBHOOK_ENDPOINT_ID
    : null;
  const liveSetupVerified = env.STRIPE_LIVE_SETUP_VERIFIED === "1";
  const liveBillingAccepted = env.STRIPE_LIVE_BILLING_ACCEPTED === "1";
  const liveOriginConfigured = typeof env.UNETWORK_ALLOWED_ORIGINS === "string"
    && env.UNETWORK_ALLOWED_ORIGINS.split(",").map(origin => origin.trim()).includes(LIVE_ORIGIN);
  const liveEnvironmentReady = env.NODE_ENV === "production"
    && env.NODEHUB_DEPLOYMENT === "cloudflare-workers"
    && liveOriginConfigured;
  const liveModeReady = mode === "live"
    && liveSetupVerified
    && liveBillingAccepted
    && liveEnvironmentReady
    && secretKey.startsWith("sk_live_")
    && webhookSecret.startsWith("whsec_")
    && webhookEndpointId !== null
    && starterPrice !== null
    && proPrice !== null
    && portalConfiguration !== null
    && !duplicatePrices;
  const testModeReady = mode === "test"
    && secretKey.startsWith("sk_test_")
    && webhookSecret.startsWith("whsec_")
    && !duplicatePrices
    && !liveSetupVerified
    && !liveBillingAccepted;
  return Object.freeze({
    mode,
    secretKey,
    webhookSecret,
    prices,
    reconciliationPrices,
    portalConfiguration,
    webhookEndpointId,
    duplicatePrices,
    active: testModeReady || liveModeReady,
    liveSetupVerified,
    liveBillingAccepted,
    liveEnvironmentReady,
    liveModeReady,
    livemode: liveModeReady,
  });
}

function tenantFor(session, tenantDirectory) {
  try { return tenantDirectory.resolveSession(session); }
  catch (error) {
    if (error instanceof TenantDirectoryError) throw error;
    throw new StripeBillingError("BILLING_ACCOUNT_UNAVAILABLE", 503);
  }
}

function safeOrigin(origin) {
  let parsed;
  try { parsed = new URL(origin); } catch { throw new StripeBillingError("BILLING_ORIGIN_INVALID", 403); }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") throw new StripeBillingError("BILLING_ORIGIN_INVALID", 403);
  if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new StripeBillingError("BILLING_ORIGIN_INVALID", 403);
  return parsed.origin;
}

function sessionLivemodeMatches(sessionId, livemode) {
  return typeof sessionId === "string" && (livemode ? sessionId.startsWith("cs_live_") : sessionId.startsWith("cs_test_"));
}

function intervalLabel(interval, count) {
  if (!new Set(["day", "week", "month", "year"]).has(interval) || !Number.isSafeInteger(count) || count < 1 || count > 36) return null;
  return count === 1 ? interval : `${count} ${interval}s`;
}

function moneyAmount(price) {
  if (Number.isSafeInteger(price?.unit_amount) && price.unit_amount >= 0) return price.unit_amount;
  return null;
}

function verifiedPlanPrice(price, priceId, definition, expectedLivemode = false) {
  const amount = moneyAmount(price);
  const interval = intervalLabel(price?.recurring?.interval, price?.recurring?.interval_count);
  const expected = definition?.monthlyPrice;
  if (price?.id !== priceId || price?.livemode !== expectedLivemode || price?.active !== true || price?.type !== "recurring" || price?.billing_scheme !== "per_unit"
    || amount === null || interval === null || typeof price.currency !== "string" || !/^[a-z]{3}$/.test(price.currency)
    || !expected || price.currency.toUpperCase() !== expected.currency || amount !== expected.unitAmount || interval !== expected.interval) return null;
  return { amount, currency: price.currency.toUpperCase(), interval };
}

function safeHostedUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ["invoice.stripe.com", "pay.stripe.com"].includes(url.hostname) ? url.toString() : null;
  } catch { return null; }
}

function sanitizeInvoice(invoice) {
  if (!invoice || typeof invoice !== "object" || typeof invoice.id !== "string" || typeof invoice.currency !== "string" || !/^[a-z]{3}$/.test(invoice.currency)) return null;
  const createdAt = Number.isSafeInteger(invoice.created) && invoice.created > 0 ? new Date(invoice.created * 1000).toISOString() : null;
  return Object.freeze({
    id: invoice.id,
    number: typeof invoice.number === "string" && invoice.number.length <= 128 ? invoice.number : null,
    status: typeof invoice.status === "string" && /^[a-z_]{1,32}$/.test(invoice.status) ? invoice.status : "unknown",
    currency: invoice.currency.toUpperCase(),
    amountDue: Number.isSafeInteger(invoice.amount_due) ? invoice.amount_due : null,
    amountPaid: Number.isSafeInteger(invoice.amount_paid) ? invoice.amount_paid : null,
    createdAt,
    hostedInvoiceUrl: safeHostedUrl(invoice.hosted_invoice_url),
    invoicePdfUrl: safeHostedUrl(invoice.invoice_pdf),
  });
}

async function readBoundedJson(response, controller) {
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_STRIPE_RESPONSE_BYTES) throw new StripeBillingError("STRIPE_RESPONSE_TOO_LARGE", 502);
  if (!response.body?.getReader) throw new StripeBillingError("STRIPE_RESPONSE_INVALID", 502);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_STRIPE_RESPONSE_BYTES) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new StripeBillingError("STRIPE_RESPONSE_TOO_LARGE", 502);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof StripeBillingError) throw error;
    throw new StripeBillingError("STRIPE_RESPONSE_INVALID", 502);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new StripeBillingError("STRIPE_RESPONSE_INVALID", 502); }
}

export function createStripeBilling({ env = {}, tenantDirectory, stripeFetch = globalThis.fetch, now = Date.now, checkoutReservationStore } = {}) {
  if (!tenantDirectory || typeof tenantDirectory.resolveSession !== "function") throw new Error("BILLING_TENANT_DIRECTORY_INVALID");
  if (typeof stripeFetch !== "function") throw new Error("STRIPE_FETCH_INVALID");
  checkoutReservationStore ??= createMemoryStripeCheckoutReservationStore({ now });
  if (!checkoutReservationStore || typeof checkoutReservationStore.claim !== "function" || typeof checkoutReservationStore.complete !== "function" || typeof checkoutReservationStore.release !== "function" || typeof checkoutReservationStore.get !== "function" || typeof checkoutReservationStore.ready !== "function") throw new Error("BILLING_CHECKOUT_RESERVATION_STORE_INVALID");
  const config = configFromEnv(env);

  function requireStripe() {
    if (config.mode === "live" && !config.liveModeReady) throw new StripeBillingError("LIVE_BILLING_NOT_ACCEPTED", 503);
    if (!config.active) throw new StripeBillingError(config.duplicatePrices ? "BILLING_PRICE_CONFIGURATION_INVALID" : "BILLING_NOT_CONFIGURED", 503);
  }

  async function stripeRequest(method, path, { params, idempotencyKey } = {}) {
    requireStripe();
    const url = new URL(`${STRIPE_API}${path}`);
    if (params) for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    const body = method === "POST" && params ? new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)])) : undefined;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), STRIPE_TIMEOUT_MS);
    try {
      const response = await stripeFetch(url, {
        method,
        headers: {
          authorization: `Bearer ${config.secretKey}`,
          accept: "application/json",
          ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
        ...(body ? { body } : {}),
        signal: controller.signal,
      });
      const data = await readBoundedJson(response, controller);
      if (!response.ok || !data || typeof data !== "object" || Array.isArray(data)) {
        const status = response.status === 404 ? 404 : response.status === 429 ? 503 : 502;
        throw new StripeBillingError(response.status === 404 ? "STRIPE_RESOURCE_NOT_FOUND" : "STRIPE_REQUEST_REJECTED", status);
      }
      return data;
    } catch (error) {
      if (error instanceof StripeBillingError) throw error;
      throw new StripeBillingError("STRIPE_REQUEST_FAILED", 502);
    } finally { clearTimeout(timeout); }
  }

  function portalFeaturesReady(configuration) {
    if (configuration?.id !== config.portalConfiguration || configuration?.active !== true || configuration?.livemode !== config.livemode) return false;
    const features = configuration.features;
    const subscriptionUpdate = features?.subscription_update;
    const updateTypes = subscriptionUpdate?.default_allowed_updates;
    const listedPrices = Array.isArray(subscriptionUpdate?.products)
      ? subscriptionUpdate.products.flatMap(product => Array.isArray(product?.prices) ? product.prices : [])
      : [];
    const allowedPrices = new Set(listedPrices);
    const configuredPrices = new Set(config.prices.values());
    return features?.payment_method_update?.enabled === true
      && features?.invoice_history?.enabled === true
      && features?.subscription_cancel?.enabled === true
      && features?.subscription_cancel?.mode === "at_period_end"
      && features?.subscription_cancel?.proration_behavior === "none"
      && subscriptionUpdate?.enabled === true
      && Array.isArray(updateTypes) && updateTypes.length === 1 && updateTypes[0] === "price"
      && subscriptionUpdate?.proration_behavior === "none"
      && listedPrices.every(priceId => typeof priceId === "string" && priceId.length > 0)
      && listedPrices.length === allowedPrices.size
      && configuredPrices.size === allowedPrices.size
      && [...configuredPrices].every(priceId => allowedPrices.has(priceId));
  }

  async function getPortalConfiguration() {
    if (!config.portalConfiguration) return null;
    const configuration = await stripeRequest("GET", `/billing_portal/configurations/${encodeURIComponent(config.portalConfiguration)}`);
    return portalFeaturesReady(configuration) ? configuration : null;
  }

  async function verifyLiveProviderSetup() {
    if (config.mode !== "live") return { prices: null, portal: null };
    if (!config.liveModeReady) return null;
    try {
      const account = await stripeRequest("GET", "/account");
      if (account.charges_enabled !== true || account.payouts_enabled !== true || account.details_submitted !== true) return null;

      const endpoint = await stripeRequest("GET", `/webhook_endpoints/${encodeURIComponent(config.webhookEndpointId)}`);
      const enabledEvents = endpoint.enabled_events;
      if (!Array.isArray(enabledEvents)) return null;
      const eventSet = new Set(enabledEvents);
      if (endpoint.id !== config.webhookEndpointId
        || endpoint.status !== "enabled"
        || endpoint.livemode !== true
        || endpoint.url !== LIVE_WEBHOOK_URL
        || enabledEvents.length !== BILLING_EVENTS.length
        || eventSet.size !== BILLING_EVENTS.length
        || !BILLING_EVENTS.every(event => eventSet.has(event))) return null;

      const prices = new Map();
      for (const [planId, priceId] of config.prices) {
        const price = await stripeRequest("GET", `/prices/${encodeURIComponent(priceId)}`);
        const verified = verifiedPlanPrice(price, priceId, getPlanDefinition(planId), true);
        if (!verified) return null;
        prices.set(planId, verified);
      }
      if (!prices.has("starter") || !prices.has("pro")) return null;
      const portal = await getPortalConfiguration();
      if (!portal) return null;
      return { prices, portal };
    } catch {
      // Do not expose provider errors or partial readiness. Live billing only
      // becomes available after every read-only prerequisite succeeds.
      return null;
    }
  }

  async function readPortalReadiness(shouldCheck) {
    if (!shouldCheck) return { available: false, reason: null };
    if (!config.portalConfiguration) return { available: false, reason: "The Stripe customer portal is not configured." };
    try {
      const configuration = await getPortalConfiguration();
      return configuration
        ? { available: true, reason: null }
        : { available: false, reason: "Configure Stripe portal plan changes, payment methods, invoice history, and end-of-period cancellation before enabling self-service." };
    } catch {
      return { available: false, reason: "The Stripe customer portal could not be verified. Invoice history remains available." };
    }
  }

  function accountStatus(session) {
    const tenant = tenantFor(session, tenantDirectory);
    const resolvedPlanId = effectivePlanId(tenant.plan, tenant.subscription.status);
    const plan = getPlanDefinition(resolvedPlanId);
    const checkoutStateAllowed = new Set(["not_configured", "canceled", "incomplete_expired"]).has(tenant.subscription.status);
    const choices = config.active && !config.duplicatePrices && checkoutStateAllowed
      ? [...config.prices].map(([planId, priceId]) => ({ planId, priceId, definition: getPlanDefinition(planId) })).filter(choice => choice.definition)
      : [];
    const portalAvailable = config.active && Boolean(tenant.subscription.customerId && config.portalConfiguration);
    const invoiceHistoryAvailable = config.active && Boolean(tenant.subscription.customerId);
    return Object.freeze({
      mode: config.mode,
      configured: config.active,
      liveBillingBlocked: config.mode === "live" && !config.liveModeReady,
      currentPlan: {
        id: plan?.id ?? canonicalPlanId(resolvedPlanId),
        label: plan?.label ?? "Unknown plan",
        recommendedFor: plan?.recommendedFor ?? null,
        monthlyAiRuns: plan?.limits.monthlyAiRuns ?? null,
        monthlyPrice: plan?.monthlyPrice ?? null,
      },
      subscription: {
        status: tenant.subscription.status,
        currentPeriodEnd: tenant.subscription.currentPeriodEnd,
        cancelAtPeriodEnd: tenant.subscription.cancelAtPeriodEnd === true,
        customerLinked: typeof tenant.subscription.customerId === "string",
      },
      availablePlans: choices.map(({ planId, definition }) => ({
        planId,
        label: definition.label,
        recommendedFor: definition.recommendedFor,
        monthlyAiRuns: definition.limits.monthlyAiRuns,
        monthlyMessageAssist: definition.limits.monthlyMessageAssist,
      })),
      checkoutAvailable: choices.length > 0,
      portalAvailable,
      portalUnavailableReason: portalAvailable ? null : config.active && tenant.subscription.customerId ? "The Stripe customer portal is not configured." : null,
      invoiceHistoryAvailable,
      configurationMessage: config.active ? null : config.mode === "live" ? "Live billing is closed pending commercial and production approval." : "Billing is not configured for this environment.",
    });
  }

  async function status(session) {
    const tenant = tenantFor(session, tenantDirectory);
    const base = accountStatus(session);
    const liveReadiness = config.mode === "live" && config.active ? await verifyLiveProviderSetup() : null;
    const liveProviderReady = config.mode !== "live" || liveReadiness !== null;
    const availablePlans = [];
    for (const configured of liveProviderReady ? base.availablePlans : []) {
      const priceId = config.prices.get(configured.planId);
      try {
        const price = liveReadiness?.prices.get(configured.planId)
          ?? await stripeRequest("GET", `/prices/${encodeURIComponent(priceId)}`);
        const verified = liveReadiness
          ? price
          : verifiedPlanPrice(price, priceId, getPlanDefinition(configured.planId), false);
        if (!verified) continue;
        availablePlans.push({ ...configured, ...verified });
      } catch (error) {
        if (error instanceof StripeBillingError) throw error;
        throw new StripeBillingError("STRIPE_PRICE_READ_FAILED", 502);
      }
    }
    const portal = liveReadiness
      ? { available: Boolean(tenant.subscription.customerId), reason: null }
      : liveProviderReady ? await readPortalReadiness(base.portalAvailable) : { available: false, reason: "Live Stripe resources are not ready for billing." };
    const checkoutStorageReady = await checkoutReservationStore.ready().catch(() => false);
    const checkoutAvailable = liveProviderReady && base.checkoutAvailable && availablePlans.length > 0 && checkoutStorageReady;
    return Object.freeze({
      ...base,
      configured: base.configured && liveProviderReady,
      liveBillingBlocked: base.liveBillingBlocked || !liveProviderReady,
      configurationMessage: liveProviderReady ? base.configurationMessage : "Live Stripe resources are not ready for billing.",
      subscription: {
        ...base.subscription,
        customerLinked: Boolean(tenant.subscription.customerId),
      },
      availablePlans,
      checkoutAvailable,
      invoiceHistoryAvailable: base.invoiceHistoryAvailable && liveProviderReady,
      checkoutUnavailableReason: base.checkoutAvailable && !checkoutStorageReady
        ? "Checkout storage is not ready. Apply the billing database migration before enabling Checkout."
        : !liveProviderReady ? "Live Stripe resources are not ready for billing."
          : base.checkoutAvailable && availablePlans.length === 0 ? "No recurring plan prices are ready." : null,
      portalAvailable: liveProviderReady && portal.available,
      portalUnavailableReason: portal.reason ?? base.portalUnavailableReason,
    });
  }

  async function invoices(session) {
    const tenant = tenantFor(session, tenantDirectory);
    if (!config.active || !tenant.subscription.customerId) return Object.freeze({ invoices: [], available: false });
    if (config.mode === "live" && !await verifyLiveProviderSetup()) return Object.freeze({ invoices: [], available: false });
    if (!CUSTOMER_ID.test(tenant.subscription.customerId)) throw new StripeBillingError("BILLING_CUSTOMER_ID_INVALID", 503);
    const result = await stripeRequest("GET", "/invoices", { params: { customer: tenant.subscription.customerId, limit: 12 } });
    if (!Array.isArray(result.data)) throw new StripeBillingError("STRIPE_INVOICE_RESPONSE_INVALID", 502);
    return Object.freeze({ invoices: result.data.slice(0, 12).map(sanitizeInvoice).filter(Boolean), available: true });
  }

  async function checkout(session, { origin, planId, idempotencyKey } = {}) {
    const tenant = tenantFor(session, tenantDirectory);
    if (!config.active) requireStripe();
    if (!await checkoutReservationStore.ready().catch(() => false)) throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_UNAVAILABLE", 503);
    if (typeof planId !== "string" || !config.prices.has(planId) || !getPlanDefinition(planId)) throw new StripeBillingError("BILLING_PLAN_NOT_AVAILABLE", 400);
    if (config.mode !== "test" && config.mode !== "live") throw new StripeBillingError("BILLING_NOT_CONFIGURED", 503);
    const liveReadiness = config.mode === "live" ? await verifyLiveProviderSetup() : null;
    if (config.mode === "live" && !liveReadiness) throw new StripeBillingError("LIVE_BILLING_NOT_ACCEPTED", 503);
    const priceId = config.prices.get(planId);
    const currentPrice = liveReadiness?.prices.get(planId)
      ?? await stripeRequest("GET", `/prices/${encodeURIComponent(priceId)}`);
    if (!currentPrice || (!liveReadiness && !verifiedPlanPrice(currentPrice, priceId, getPlanDefinition(planId), false))) throw new StripeBillingError("BILLING_PRICE_NOT_READY", 503);
    if (typeof idempotencyKey !== "string" || !REQUEST_ID.test(idempotencyKey)) throw new StripeBillingError("BILLING_IDEMPOTENCY_KEY_INVALID", 400);
    if (!new Set(["not_configured", "canceled", "incomplete_expired"]).has(tenant.subscription.status)) throw new StripeBillingError("BILLING_SUBSCRIPTION_ALREADY_EXISTS", 409);
    if (tenant.subscription.customerId && !CUSTOMER_ID.test(tenant.subscription.customerId)) throw new StripeBillingError("BILLING_CUSTOMER_ID_INVALID", 503);
    const trustedOrigin = safeOrigin(origin);
    const nowSeconds = Math.floor(now() / 1000);
    let reservation = await checkoutReservationStore.get({ accountId: tenant.accountId });
    // Sandbox sessions belong to a separate Stripe namespace and cannot create
    // or settle a live subscription. Drop a retained sandbox reservation when
    // switching this account to live, without querying live Stripe for a test ID.
    if (config.livemode && reservation?.sessionId?.startsWith("cs_test_")) {
      await checkoutReservationStore.release({ accountId: tenant.accountId, sessionId: reservation.sessionId });
      reservation = null;
    }
    // A stored session is reusable while active. After its bounded expiration,
    // confirm Stripe marked it expired before allowing a new attempt. A completed
    // session remains reserved until its subscription webhook updates this account.
    if (reservation?.sessionId && reservation.sessionExpiresAt <= nowSeconds) {
      if (!sessionLivemodeMatches(reservation.sessionId, config.livemode)) throw new StripeBillingError("BILLING_CHECKOUT_SESSION_MODE_MISMATCH", 409);
      const previousSession = await stripeRequest("GET", `/checkout/sessions/${encodeURIComponent(reservation.sessionId)}`);
      const previousSubscriptionId = typeof previousSession?.subscription === "string" ? previousSession.subscription : previousSession?.subscription?.id;
      const completedSubscriptionHasEnded = previousSession?.status === "complete"
        && previousSubscriptionId === tenant.subscription.subscriptionId
        && new Set(["canceled", "incomplete_expired"]).has(tenant.subscription.status);
      if (previousSession?.id !== reservation.sessionId || (previousSession?.status !== "expired" && !completedSubscriptionHasEnded)) throw new StripeBillingError("BILLING_CHECKOUT_SESSION_PENDING", 409);
      await checkoutReservationStore.release({ accountId: tenant.accountId, sessionId: reservation.sessionId });
    }
    if (reservation && !reservation.sessionId && reservation.sessionExpiresAt <= nowSeconds && reservation.expiresAt > nowSeconds) {
      throw new StripeBillingError("BILLING_CHECKOUT_SESSION_PENDING", 409);
    }
    const claim = await checkoutReservationStore.claim({ accountId: tenant.accountId, planId, idempotencyKey, nowSeconds });
    if (claim?.state !== "claimed" || !claim.reservation) throw new StripeBillingError("BILLING_CHECKOUT_IN_PROGRESS", 409);
    reservation = claim.reservation;
    if (reservation.sessionId && !sessionLivemodeMatches(reservation.sessionId, config.livemode)) throw new StripeBillingError("BILLING_CHECKOUT_SESSION_MODE_MISMATCH", 409);
    const params = {
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      "client_reference_id": tenant.accountId,
      "metadata[nodehubAccountId]": tenant.accountId,
      "metadata[nodehubPlanId]": planId,
      "subscription_data[metadata][nodehubAccountId]": tenant.accountId,
      "subscription_data[metadata][nodehubPlanId]": planId,
      success_url: `${trustedOrigin}/#/billing`,
      cancel_url: `${trustedOrigin}/#/billing`,
      expires_at: reservation.sessionExpiresAt,
      ...(tenant.subscription.customerId ? { customer: tenant.subscription.customerId } : {}),
    };
    const checkoutIdempotencyKey = config.livemode
      ? `nodehub:checkout:live:${tenant.accountId}:${reservation.idempotencyKey}`
      : `nodehub:checkout:${tenant.accountId}:${reservation.idempotencyKey}`;
    const result = await stripeRequest("POST", "/checkout/sessions", { params, idempotencyKey: checkoutIdempotencyKey });
    if (typeof result.id !== "string" || !CHECKOUT_SESSION_ID.test(result.id) || !sessionLivemodeMatches(result.id, config.livemode) || typeof result.url !== "string" || !result.url.startsWith("https://checkout.stripe.com/")) throw new StripeBillingError("STRIPE_CHECKOUT_RESPONSE_INVALID", 502);
    try {
      await checkoutReservationStore.complete({ accountId: tenant.accountId, idempotencyKey: reservation.idempotencyKey, sessionId: result.id });
    } catch {
      // Stripe may already have created the hosted session. Keep the reservation
      // locked so an uncertain storage write cannot open a second charge path.
      throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_UNAVAILABLE", 503);
    }
    return Object.freeze({ url: result.url });
  }

  async function portal(session, { origin, idempotencyKey } = {}) {
    const tenant = tenantFor(session, tenantDirectory);
    requireStripe();
    if (config.mode !== "test" && config.mode !== "live") throw new StripeBillingError("BILLING_NOT_CONFIGURED", 503);
    const liveReadiness = config.mode === "live" ? await verifyLiveProviderSetup() : null;
    if (config.mode === "live" && !liveReadiness) throw new StripeBillingError("LIVE_BILLING_NOT_ACCEPTED", 503);
    if (!tenant.subscription.customerId || !CUSTOMER_ID.test(tenant.subscription.customerId)) throw new StripeBillingError("BILLING_CUSTOMER_NOT_FOUND", 409);
    if (!config.portalConfiguration) throw new StripeBillingError("BILLING_PORTAL_NOT_CONFIGURED", 503);
    if (!liveReadiness && !await getPortalConfiguration()) throw new StripeBillingError("BILLING_PORTAL_FEATURES_NOT_READY", 503);
    if (typeof idempotencyKey !== "string" || !REQUEST_ID.test(idempotencyKey)) throw new StripeBillingError("BILLING_IDEMPOTENCY_KEY_INVALID", 400);
    const trustedOrigin = safeOrigin(origin);
    const result = await stripeRequest("POST", "/billing_portal/sessions", {
      params: {
        customer: tenant.subscription.customerId,
        configuration: config.portalConfiguration,
        return_url: `${trustedOrigin}/#/billing`,
      },
      idempotencyKey: config.livemode
        ? `nodehub:portal:live:${tenant.accountId}:${idempotencyKey}`
        : `nodehub:portal:${tenant.accountId}:${idempotencyKey}`,
    });
    if (typeof result.url !== "string" || !result.url.startsWith("https://billing.stripe.com/")) throw new StripeBillingError("STRIPE_PORTAL_RESPONSE_INVALID", 502);
    return Object.freeze({ url: result.url });
  }

  async function releaseCheckoutReservationForSubscription({ accountId, subscriptionId } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId) || typeof subscriptionId !== "string" || !SUBSCRIPTION_ID.test(subscriptionId)) {
      throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_INVALID", 400);
    }
    let reservation;
    try { reservation = await checkoutReservationStore.get({ accountId }); }
    catch { throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503); }
    if (!reservation?.sessionId || !CHECKOUT_SESSION_ID.test(reservation.sessionId)) return false;
    if (!sessionLivemodeMatches(reservation.sessionId, config.livemode)) {
      // Sandbox sessions are a separate Stripe namespace. A live subscription
      // makes an old test reservation obsolete, so remove it without querying
      // live Stripe. Never let test-mode cleanup inspect or release a live ID.
      if (!config.livemode || !reservation.sessionId.startsWith("cs_test_")) return false;
      try {
        await checkoutReservationStore.release({ accountId, sessionId: reservation.sessionId });
        return true;
      } catch { throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503); }
    }
    let hostedSession;
    try {
      hostedSession = await stripeRequest("GET", `/checkout/sessions/${encodeURIComponent(reservation.sessionId)}`);
    } catch (error) {
      // A 404 means this reserved session cannot ever settle. Clear that stale
      // pointer so a completed subscription webhook is not retried forever.
      // Network, rate-limit, and Stripe server failures remain retryable.
      if (error?.code === "STRIPE_RESOURCE_NOT_FOUND" && error.status === 404) {
        try {
          await checkoutReservationStore.release({ accountId, sessionId: reservation.sessionId });
          return true;
        } catch { throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503); }
      }
      throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503);
    }
    if (!hostedSession || typeof hostedSession !== "object" || Array.isArray(hostedSession)) {
      throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503);
    }
    const linkedSubscription = typeof hostedSession.subscription === "string" ? hostedSession.subscription : hostedSession.subscription?.id;
    if (hostedSession.id !== reservation.sessionId || hostedSession.status !== "complete" || linkedSubscription !== subscriptionId) return false;
    try {
      await checkoutReservationStore.release({ accountId, sessionId: reservation.sessionId });
      return true;
    } catch { throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503); }
  }

  async function reconcileSubscription(subscriptionId) {
    if (typeof subscriptionId !== "string" || !SUBSCRIPTION_ID.test(subscriptionId)) throw new StripeBillingError("BILLING_SUBSCRIPTION_ID_INVALID", 400);
    return stripeRequest("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  }

  function planForSubscription(subscription) {
    if (typeof subscription?.metadata?.nodehubAccountId !== "string" || !ACCOUNT_ID.test(subscription.metadata.nodehubAccountId)) throw new StripeBillingError("BILLING_TENANT_ID_INVALID", 400);
    const items = subscription.items?.data;
    if (!Array.isArray(items) || items.length !== 1 || (items[0].quantity ?? 1) !== 1) throw new StripeBillingError("BILLING_SUBSCRIPTION_ITEMS_UNSUPPORTED", 400);
    const priceId = typeof items[0].price === "string" ? items[0].price : items[0].price?.id;
    const planId = config.reconciliationPrices.get(priceId);
    if (!planId) throw new StripeBillingError("BILLING_PRICE_UNRECOGNIZED", 400);
    const currentPeriodEnd = subscription.current_period_end === null || subscription.current_period_end === undefined
      ? null
      : Number.isSafeInteger(subscription.current_period_end) && subscription.current_period_end > 0
        && Number.isFinite(new Date(subscription.current_period_end * 1000).getTime())
        ? new Date(subscription.current_period_end * 1000).toISOString()
        : (() => { throw new StripeBillingError("BILLING_PERIOD_INVALID", 400); })();
    if (typeof subscription.customer !== "string" || !CUSTOMER_ID.test(subscription.customer) || typeof subscription.id !== "string" || !SUBSCRIPTION_ID.test(subscription.id)) throw new StripeBillingError("BILLING_SUBSCRIPTION_INVALID", 400);
    if (typeof subscription.status !== "string" || !/^[a-z_]{1,32}$/.test(subscription.status)) throw new StripeBillingError("BILLING_SUBSCRIPTION_STATUS_INVALID", 400);
    return {
      accountId: subscription.metadata.nodehubAccountId,
      planId,
      status: subscription.status,
      provider: "stripe",
      customerId: subscription.customer,
      subscriptionId: subscription.id,
      currentPeriodEnd,
      cancelAtPeriodEnd: subscription.cancel_at_period_end === true,
    };
  }

  async function receiveWebhook(event) {
    if (!config.active || config.mode !== "test") throw new StripeBillingError(config.mode === "live" ? "LIVE_BILLING_NOT_ACCEPTED" : "BILLING_NOT_CONFIGURED", 503);
    if (!event || event.livemode !== false) throw new StripeBillingError("BILLING_LIVEMODE_MISMATCH", 400);
    const eventType = event.type;
    if (!new Set(["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"]).has(eventType)) throw new StripeBillingError("BILLING_EVENT_TYPE_UNSUPPORTED", 400);
    const subscriptionId = event.data?.object?.id;
    const current = await reconcileSubscription(subscriptionId);
    const mapped = planForSubscription(current);
    if (eventType === "customer.subscription.deleted") mapped.status = "canceled";
    return mapped;
  }

  // Legacy live webhooks are retained only so existing subscriptions can be
  // reconciled. This path is intentionally GET-only and does not depend on the
  // live billing enablement gate: it cannot create sessions, change a portal,
  // or issue any financial operation. The signed event identifies the object;
  // Stripe's current subscription and configured live Price mapping determine
  // the state that NodeHub stores.
  async function reconcileLegacyLiveWebhook(event) {
    const eventObject = event?.data?.object;
    const subscriptionId = typeof eventObject?.id === "string" ? eventObject.id : "";
    if (event?.livemode !== true || !SUBSCRIPTION_ID.test(subscriptionId)) throw new StripeBillingError("BILLING_LIVE_EVENT_INVALID", 400);
    if (!config.secretKey.startsWith("sk_live_") || config.duplicatePrices || config.reconciliationPrices.size === 0) {
      throw new StripeBillingError("BILLING_LIVE_RECONCILIATION_NOT_CONFIGURED", 503);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), STRIPE_TIMEOUT_MS);
    let current;
    try {
      const url = new URL(`${STRIPE_API}/subscriptions/${encodeURIComponent(subscriptionId)}`);
      const response = await stripeFetch(url, {
        method: "GET",
        headers: { authorization: `Bearer ${config.secretKey}`, accept: "application/json" },
        signal: controller.signal,
      });
      current = await readBoundedJson(response, controller);
      if (!response.ok || !current || typeof current !== "object" || Array.isArray(current)) {
        throw new StripeBillingError(response.status === 404 ? "STRIPE_RESOURCE_NOT_FOUND" : "STRIPE_REQUEST_REJECTED", response.status === 404 ? 404 : 502);
      }
    } catch (error) {
      if (error instanceof StripeBillingError) throw error;
      throw new StripeBillingError("BILLING_LIVE_RECONCILIATION_FAILED", 502);
    } finally { clearTimeout(timeout); }

    if (current.id !== subscriptionId || current.livemode !== true) throw new StripeBillingError("BILLING_LIVE_SUBSCRIPTION_MISMATCH", 409);
    const eventCustomer = typeof eventObject.customer === "string" ? eventObject.customer : eventObject.customer?.id;
    if (eventCustomer && current.customer !== eventCustomer) throw new StripeBillingError("BILLING_LIVE_CUSTOMER_MISMATCH", 409);
    const eventAccount = eventObject.accountId ?? eventObject.metadata?.nodehubAccountId;
    const mapped = planForSubscription(current);
    if (typeof eventAccount === "string" && mapped.accountId !== eventAccount) throw new StripeBillingError("BILLING_LIVE_TENANT_MISMATCH", 409);
    return mapped;
  }

  return Object.freeze({
    status,
    invoices,
    checkout,
    portal,
    releaseCheckoutReservationForSubscription,
    receiveWebhook,
    reconcileLegacyLiveWebhook,
    configuration: Object.freeze({ mode: config.mode, active: config.active, livemode: config.livemode }),
  });
}
