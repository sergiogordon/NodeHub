import { fileURLToPath } from "node:url";
import { licensePassWritesFrozenFromEnv } from "../server/bff.mjs";
import { LICENSE_PASS_WRITE_APPROVED } from "../server/license-pass-provider.mjs";
export function frozenNodeRollbackEnv(env = {}) {
  if (LICENSE_PASS_WRITE_APPROVED !== false) throw new Error("PASS_ROLLBACK_ISSUANCE_MUST_REMAIN_OFF");
  const frozen = { ...env, NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" };
  if (!licensePassWritesFrozenFromEnv(frozen)) throw new Error("PASS_ROLLBACK_FREEZE_REQUIRED");
  return frozen;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  Object.assign(process.env, frozenNodeRollbackEnv(process.env));
  if (process.argv.slice(2).join(" ") === "--check-only") console.log(JSON.stringify({ passWritesFrozen: true, issuanceApproved: false, started: false }));
  else {
    if (process.argv.length !== 2 || process.env.NODE_ENV !== "production") throw new Error("PASS_FROZEN_NODE_ROLLBACK_PRODUCTION_REQUIRED");
    await import("../server/production.mjs");
  }
}
