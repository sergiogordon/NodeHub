export function eligiblePassConfigurationTarget(baseUrl, freshWallet) {
  return baseUrl === "https://staging.unetworknodes.io" && freshWallet === true;
}
export async function runPassConfigurationAcceptance({ baseUrl, freshWallet, call, record }) {
  if (!eligiblePassConfigurationTarget(baseUrl, freshWallet)) throw new Error("PASS_CONFIGURATION_FRESH_STAGING_REQUIRED");
  const ensure = (name, ok) => { record(name, Boolean(ok)); if (!ok) throw new Error("PASS_CONFIGURATION_ACCEPTANCE_FAILED"); };
  const read = async widgetId => {
    const response = await call("/api/license-pass/passes" + (widgetId ? "?widgetId=" + encodeURIComponent(widgetId) : ""));
    ensure("pass-specific storage read succeeds", response.status === 200 && Array.isArray(response.json?.data?.passes));
    return response.json.data;
  };
  const post = body => call("/api/license-pass/passes", { method: "POST", body });
  const initial = await read();
  ensure("fresh staging tenant has no customer pass configuration and issuance is off", initial.passes.length === 0 && initial.pool.total === 0 && initial.writeGate.enabled === false);
  const specs = [
    { name: "Acceptance Alpha", terms: "Synthetic alpha terms", leaseTerms: { sharePercentage: 75, durationMonths: 3, minUptimePercentage: 60, marketplaceOn: false }, policy: { hardLimit: 0, allowedOrigins: ["https://alpha.example"], passExpiresAt: null } },
    { name: "Acceptance Beta", terms: "Synthetic beta terms", leaseTerms: { sharePercentage: 30, durationMonths: 6, minUptimePercentage: 75, marketplaceOn: false }, policy: { hardLimit: 0, allowedOrigins: ["https://beta.example"], passExpiresAt: null } },
  ];
  for (const spec of specs) {
    const committed = await post({ action: "create", ...spec });
    ensure("create cap-zero paused pass succeeds without pool or provider issuance", committed.status === 200);
    // Discard the committed response payload to model a lost response. Recover
    // through the authoritative list, never by sending a second create.
    const recovered = await read();
    const candidates = recovered.passes.filter(pass => pass.name === spec.name);
    ensure("interrupted create recovers exactly one paused pass", candidates.length === 1 && candidates[0].state === "closed" && candidates[0].hardLimit === 0);
    spec.widgetId = candidates[0].widgetId;
  }
  ensure("independent pass creation preserves exactly two records", (await read()).passes.length === 2 && specs[0].widgetId !== specs[1].widgetId);
  for (const spec of specs) {
    const selected = await read(spec.widgetId);
    ensure("independent terms, domains, caps and empty pools survive readback", selected.widget.name === spec.name && selected.widget.terms === spec.terms && selected.widget.hardLimit === 0
      && JSON.stringify(selected.widget.allowedOrigins) === JSON.stringify(spec.policy.allowedOrigins)
      && selected.terms.sharePercentage === spec.leaseTerms.sharePercentage && selected.terms.durationMonths === spec.leaseTerms.durationMonths
      && selected.terms.minUptimePercentage === spec.leaseTerms.minUptimePercentage && selected.pool.total === 0 && selected.admissions === 0);
    const revision = selected.widget.revision;
    const saved = await post({ action: "save", widgetId: spec.widgetId, expectedRevision: revision, name: spec.name + " edited", terms: spec.terms });
    ensure("independent edit commits", saved.status === 200);
    const after = await read(spec.widgetId);
    ensure("lost edit response recovers authoritative revision", after.widget.name === spec.name + " edited" && after.widget.revision > revision);
    const repeated = await post({ action: "save", widgetId: spec.widgetId, expectedRevision: revision, name: "Must not replace saved edit" });
    ensure("repeated stale edit is refused", repeated.status === 409 && repeated.json?.error?.code === "LICENSE_PASS_EDIT_CONFLICT");
    const paused = await post({ action: "close", widgetId: spec.widgetId, expectedRevision: after.widget.revision });
    ensure("pause commits without issuing", paused.status === 200 && paused.json?.data?.widget?.state === "closed");
    const stalePause = await post({ action: "close", widgetId: spec.widgetId, expectedRevision: after.widget.revision });
    ensure("repeated stale pause is refused", stalePause.status === 409);
  }
  const final = await read();
  ensure("staging leaves only two paused cap-zero passes and no allocations", final.passes.length === 2 && final.passes.every(pass => pass.state === "closed" && pass.hardLimit === 0));
}
