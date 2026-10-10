import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, utimesSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { writeDeterministicTar } from "./build-frozen-node-rollback.mjs";

test("portable rollback tar is deterministic and preserves executable source and assets", () => {
  const root = mkdtempSync(join(tmpdir(), "rollback-tar-test-"));
  try {
    const source = join(root, "source");
    mkdirSync(join(source, "dist"), { recursive: true });
    writeFileSync(join(source, "start.sh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(source, "start.sh"), 0o755);
    writeFileSync(join(source, "dist/index.html"), "fixture");
    writeDeterministicTar(source, join(root, "one.tar"));
    utimesSync(join(source, "start.sh"), 1000000, 1000000);
    writeDeterministicTar(source, join(root, "two.tar"));
    assert.deepEqual(readFileSync(join(root, "one.tar")), readFileSync(join(root, "two.tar")));
    const inspected = JSON.parse(execFileSync("python3", ["-c", `import json, tarfile, sys
with tarfile.open(sys.argv[1]) as archive:
 print(json.dumps({i.name: [i.mode, i.mtime, i.uid, archive.extractfile(i).read().decode() if i.isfile() else None] for i in archive.getmembers()}))`, join(root, "one.tar")], { encoding: "utf8" }));
    assert.deepEqual(inspected["start.sh"], [0o755, 0, 0, "#!/bin/sh\nexit 0\n"]);
    assert.equal(inspected["dist/index.html"][3], "fixture");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
