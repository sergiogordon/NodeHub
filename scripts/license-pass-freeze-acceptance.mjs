export async function runLicensePassFreezeAcceptance({ call, record, includeMultipass = false }) {
  const config = await call("/api/license-pass/config");
  record("pass configuration remains readable during schema freeze", config.status === 200 && config.json?.maintenance?.passWritesFrozen === true);
  const activity = await call("/api/license-pass/activity");
  record("pass history remains readable during schema freeze", activity.status === 200);
  if (includeMultipass) {
    const passes = await call("/api/license-pass/passes");
    record("multipass list explains its active schema freeze", passes.status === 200 && passes.json?.data?.maintenance?.passWritesFrozen === true && Array.isArray(passes.json?.data?.passes));
  }
  for (const path of [...(includeMultipass ? ["/api/license-pass/passes"] : []), "/api/license-pass/config", "/api/license-pass/activate", "/api/license-pass/reconcile", "/api/public/license-pass/claim", "/api/public/license-pass/request"]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await call(path, { method: "POST", body: {} });
      record(`schema freeze refuses ${path} attempt ${attempt + 1}`, response.status === 503 && response.json?.error?.code === "LICENSE_PASS_WRITES_FROZEN");
    }
  }
}
