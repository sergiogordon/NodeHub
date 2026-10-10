import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { frozenNodeRollbackEnv } from "./start-frozen-node-rollback.mjs";
// Python's standard library avoids GNU-only tar flags on the supported macOS host.
export function writeDeterministicTar(source, destination) {
  execFileSync("python3", ["-c", `import pathlib, sys, tarfile
root = pathlib.Path(sys.argv[1])
with tarfile.open(sys.argv[2], "w", format=tarfile.PAX_FORMAT) as archive:
    for path in sorted(root.rglob("*")):
        info = archive.gettarinfo(str(path), arcname=str(path.relative_to(root)))
        info.uid = info.gid = 0
        info.uname = info.gname = ""
        info.mtime = 0
        info.pax_headers = {}
        if info.isfile():
            with path.open("rb") as stream:
                archive.addfile(info, stream)
        else:
            archive.addfile(info)
`, source, destination]);
}
export function buildFrozenNodeRollback({ outputDirectory = resolve(".wrangler/rollback") } = {}) {
  frozenNodeRollbackEnv({});
  const reviewedHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const directory = mkdtempSync(join(tmpdir(), "nodehub-frozen-node-"));
  try {
    execFileSync("git", ["archive", "--format=tar", "-o", join(directory, "source.tar"), reviewedHead]);
    mkdirSync(join(directory, "bundle")); execFileSync("tar", ["-xf", join(directory, "source.tar"), "-C", join(directory, "bundle")]);
    cpSync(resolve("dist"), join(directory, "bundle/dist"), { recursive: true });
    writeFileSync(join(directory, "bundle/rollback-manifest.json"), JSON.stringify({ reviewedHead, entrypoint: "scripts/start-frozen-node-rollback.mjs", passWritesFrozen: true, issuanceApproved: false }));
    writeDeterministicTar(join(directory, "bundle"), join(directory, "bundle.tar"));
    const archive = gzipSync(readFileSync(join(directory, "bundle.tar"))), sha256 = createHash("sha256").update(archive).digest("hex");
    mkdirSync(outputDirectory, { recursive: true }); const filename = `nodehub-frozen-node-${reviewedHead}.tar.gz`;
    writeFileSync(join(outputDirectory, filename), archive, { mode: 0o600 });
    const receipt = { reviewedHead, filename, sha256, entrypoint: "scripts/start-frozen-node-rollback.mjs", passWritesFrozen: true, issuanceApproved: false };
    writeFileSync(join(outputDirectory, "receipt.json"), JSON.stringify(receipt, null, 2), { mode: 0o600 }); return receipt;
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(buildFrozenNodeRollback()));
