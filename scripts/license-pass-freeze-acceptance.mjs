export async function runLicensePassFreezeAcceptance({ call, record }) {
  const config = await call("/api/license-pass/config");
  record("pass configuration remains readable during schema freeze", config.status === 200 && config.json?.maintenance?.passWritesFrozen === true);
  const activity = await call("/api/license-pass/activity");
  record("pass history remains readable during schema freeze", activity.status === 200);
  for (const path of ["/api/license-pass/config", "/api/license-pass/activate", "/api/license-pass/reconcile", "/api/public/license-pass/claim", "/api/public/license-pass/request"]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await call(path, { method: "POST", body: {} });
      record(`schema freeze refuses ${path} attempt ${attempt + 1}`, response.status === 503 && response.json?.error?.code === "LICENSE_PASS_WRITES_FROZEN");
    }
  }
}
