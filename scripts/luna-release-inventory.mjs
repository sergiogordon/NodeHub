import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

export const RELEASE_MIGRATIONS = Object.freeze([
  "0020_luna_knowledge.sql", "0021_luna_guides.sql", "0022_google_vision_reservations.sql",
  "0023_broadcast_community.sql", "0024_community_delivery_reservations.sql",
]);
// Fail closed if the remote inventory contains unknown, duplicate or missing
// baseline migrations. This tool deliberately has no remote mutation path.
export function releasePending(applied, migrations = readMigrations()) {
  if (!Array.isArray(applied) || applied.some(row => typeof row.name !== "string")) throw new Error("RELEASE_INVENTORY_INVALID");
  const names = applied.map(row => row.name);
  const known = new Set(migrations.map(row => row.name));
  if (new Set(names).size !== names.length || names.some(name => !known.has(name))) throw new Error("RELEASE_INVENTORY_UNKNOWN_OR_DUPLICATE");
  const pending = migrations.filter(row => !names.includes(row.name)).map(row => row.name);
  if (pending.some(name => !RELEASE_MIGRATIONS.includes(name))) throw new Error("RELEASE_UNREVIEWED_PENDING_MIGRATION");
  // A later migration cannot substitute for its missing predecessor.
  const firstMissing = RELEASE_MIGRATIONS.findIndex(name => pending.includes(name));
  if (firstMissing >= 0 && RELEASE_MIGRATIONS.slice(firstMissing).some(name => names.includes(name))) throw new Error("RELEASE_MIGRATION_ORDER_INVALID");
  return pending;
}
function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}
function main() {
  const archive = ["unetwork-ccv-support.md", "runtime-skill.json", "ccv-2026-09-29.json", "manifest.json"].map(name => {
    const path = `support/knowledge/${name}`;
    const blob = git("hash-object", path);
    return { path, bytes: readFileSync(path).length, blob, baselineBlob: git("rev-parse", `origin/main:${path}`), unchanged: blob === git("rev-parse", `origin/main:${path}`) };
  });
  const inventoryPath = process.argv[2];
  const pending = inventoryPath ? releasePending(JSON.parse(readFileSync(inventoryPath, "utf8"))) : null;
  console.log(JSON.stringify({ releaseSha: git("rev-parse", "HEAD"), mainSha: git("rev-parse", "origin/main"), archive, reviewedMigrations: RELEASE_MIGRATIONS, pending, remoteVerified: false, releaseReady: false, requiredLiveEvidence: ["account/plan/deployed versions", "target database IDs and migration inventory", "protected backup and recovery bookmark", "isolated restore and write-freeze plan", "staging capacity", "authoritative tenant/owner mapping", "complete owner-reviewed private publication", "Google action approval and secure credential installation"] }, null, 2));
  if (archive.some(item => !item.unchanged)) throw new Error("RELEASE_ARCHIVE_CHANGED");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
