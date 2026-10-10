import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

export function assertReceiptOutputAvailable(path) {
  if (typeof path !== "string" || !isAbsolute(path) || /[\r\n\0]/.test(path)) throw new Error("PASS_RECEIPT_OUTPUT_REQUIRED");
  if (!statSync(dirname(path)).isDirectory()) throw new Error("PASS_RECEIPT_OUTPUT_REQUIRED");
  accessSync(dirname(path), constants.W_OK);
  try { lstatSync(path); } catch (error) { if (error.code === "ENOENT") return; throw error; }
  throw new Error("PASS_RECEIPT_OUTPUT_EXISTS");
}
export function writeLocalApplyReceipt(path, receipt) {
  assertReceiptOutputAvailable(path);
  const bytes = JSON.stringify(receipt, null, 2) + "\n";
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  return createHash("sha256").update(bytes).digest("hex");
}
export function readLocalStagingReceipt({ path, sha256, reviewedHead, migration, migrationHash, databaseId }) {
  if (typeof path !== "string" || !isAbsolute(path) || !/^[0-9a-f]{64}$/.test(sha256 ?? "") || !/^[0-9a-f]{40}$/.test(reviewedHead ?? "")) throw new Error("PASS_LOCAL_STAGING_RECEIPT_REQUIRED");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 16384) throw new Error("PASS_LOCAL_STAGING_RECEIPT_INVALID");
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("PASS_LOCAL_STAGING_RECEIPT_HASH_MISMATCH");
  const receipt = JSON.parse(bytes.toString("utf8"));
  if (receipt.target !== "staging" || receipt.databaseId !== databaseId || receipt.reviewedHead !== reviewedHead
    || receipt.migration !== migration || receipt.sha256 !== migrationHash || !UUID.test(receipt.rollbackVersionId ?? "")
    || receipt.result !== "applied-and-verified" || receipt.existingPassRowsPreserved !== true || receipt.migrationLedgerPreserved !== true)
    throw new Error("PASS_LOCAL_STAGING_RECEIPT_INVALID");
  return receipt;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function assertFrozenWorkerVersion(version, { versionId, reviewedHead, databaseId }) {
  const bindings = version?.resources?.bindings;
  if (!UUID.test(versionId ?? "") || version?.id !== versionId || !/^[0-9a-f]{40}$/.test(reviewedHead ?? "")
    || version?.annotations?.["workers/message"] !== reviewedHead || !Array.isArray(bindings)
    || !bindings.some(binding => binding.name === "NODEHUB_LICENSE_PASS_WRITES_FROZEN" && binding.type === "plain_text" && binding.text === "1")
    || bindings.some(binding => binding.name === "NODEHUB_LICENSE_PASS_ISSUING" && binding.text === "1")
    || !bindings.some(binding => binding.name === "DB" && binding.type === "d1" && binding.id === databaseId)) throw new Error("PASS_FROZEN_ROLLBACK_VERSION_REQUIRED");
}
export function assertVerifiedStagingRun(run, jobs, logs, { runId, reviewedHead, migration, migrationHash, databaseId }) {
  if (run?.id !== Number(runId) || run?.repository?.full_name !== "sergiogordon/unetwork-uno-dashboard"
    || run?.event !== "workflow_dispatch" || typeof run?.path !== "string" || run.path.split("@")[0] !== ".github/workflows/license-pass-schema.yml"
    || run?.head_sha !== reviewedHead || run?.conclusion !== "success" || run?.status !== "completed"
    || !Array.isArray(jobs) || !jobs.some(job => job.name === "schema" && job.conclusion === "success")) throw new Error("PASS_SUCCESSFUL_STAGING_APPLY_RUN_REQUIRED");
  const receipts = logs.split("\n").flatMap(line => {
    const at = line.indexOf('{"target":');
    if (at < 0) return [];
    try { return [JSON.parse(line.slice(at))]; } catch { return []; }
  });
  if (!receipts.some(receipt => receipt.target === "staging" && receipt.databaseId === databaseId && receipt.reviewedHead === reviewedHead
    && receipt.migration === migration && receipt.sha256 === migrationHash && receipt.result === "applied-and-verified"
    && receipt.existingPassRowsPreserved === true)) throw new Error("PASS_SUCCESSFUL_STAGING_APPLY_RECEIPT_REQUIRED");
}
async function boundedText(response) {
  if (!response.ok) throw new Error("PASS_RELEASE_RECEIPT_READ_FAILED");
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let text = "", size = 0;
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 2 * 1024 * 1024) throw new Error("PASS_RELEASE_RECEIPT_TOO_LARGE"); text += decoder.decode(value, { stream: true }); }
    return text + decoder.decode();
  } finally { await reader.cancel(); }
}
export async function readVerifiedStagingRun({ runId, token, reviewedHead, migration, migrationHash, databaseId, fetchImpl = globalThis.fetch }) {
  if (!/^[0-9a-f]{40}$/.test(reviewedHead ?? "") || !/^[1-9]\d{0,15}$/.test(runId ?? "") || typeof token !== "string" || !token) throw new Error("PASS_STAGING_APPLY_RUN_ACCESS_REQUIRED");
  const base = "https://api.github.com/repos/sergiogordon/unetwork-uno-dashboard/actions";
  const options = { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.timeout(30000) };
  const json = async url => { try { return JSON.parse(await boundedText(await fetchImpl(url, options))); } catch { throw new Error("PASS_RELEASE_RECEIPT_READ_FAILED"); } };
  const run = await json(`${base}/runs/${runId}`), { jobs } = await json(`${base}/runs/${runId}/jobs?per_page=100`);
  const job = jobs?.find(job => job.name === "schema" && job.conclusion === "success" && Number.isSafeInteger(job.id));
  if (!job) throw new Error("PASS_SUCCESSFUL_STAGING_APPLY_RUN_REQUIRED");
  const response = await fetchImpl(`${base}/jobs/${job.id}/logs`, { ...options, redirect: "manual" });
  let logs;
  if (response.status === 302) {
    const location = response.headers.get("location");
    if (!location || new URL(location).protocol !== "https:") throw new Error("PASS_RELEASE_RECEIPT_READ_FAILED");
    // The GitHub-issued download capability receives no bearer header and is
    // never persisted or printed. There is no caller-supplied destination.
    logs = await boundedText(await fetchImpl(location, { signal: AbortSignal.timeout(30000), redirect: "error" }));
  } else logs = await boundedText(response);
  assertVerifiedStagingRun(run, jobs, logs, { runId, reviewedHead, migration, migrationHash, databaseId });
}
