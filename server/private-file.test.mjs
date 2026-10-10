import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPrivatePathSync, privatePathSecuritySync, restrictPrivatePathSync, writePrivateFileSync } from "./private-file.mjs";
import { isAbsoluteStorageFilePath } from "./storage/file-path.mjs";

test("storage paths distinguish native absolute files from relative, network, device and stream paths", () => {
  assert.equal(isAbsoluteStorageFilePath("/data/store.enc", "linux"), true);
  assert.equal(isAbsoluteStorageFilePath("C:\\data\\store.enc", "linux"), false);
  for (const path of ["C:\\data\\store.enc", "C:/data/store.enc"]) assert.equal(isAbsoluteStorageFilePath(path, "win32"), true);
  for (const path of ["", "store.enc", "C:store.enc", "/data/store.enc", "\\data\\store.enc", "\\\\server\\share\\store.enc", "\\\\?\\C:\\data\\store.enc", "C:\\data\\store.enc:stream", "C:\\data\\", "C:\\data\\store.enc ", "C:\\data\\store\0.enc"]) assert.equal(isAbsoluteStorageFilePath(path, "win32"), false, path);
});

test("private files and directories enforce native owner-only access and refuse permissive ACLs", t => {
  const dir = mkdtempSync(join(tmpdir(), "nodehub-private-file-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  restrictPrivatePathSync(dir, { directory: true });
  assertPrivatePathSync(dir, { directory: true });
  const path = join(dir, "quotes ' $ & %.enc");
  writePrivateFileSync(path, "fixture-private-value");
  assertPrivatePathSync(path);
  assert.equal(readFileSync(path, "utf8"), "fixture-private-value");
  assert.throws(() => writePrivateFileSync(path, "replacement"), { code: "EEXIST" });
  assert.equal(readFileSync(path, "utf8"), "fixture-private-value");
  if (process.platform === "win32") {
    const security = privatePathSecuritySync(path);
    assert.equal(security.rules.length, 1);
    assert.equal(security.rules[0].sid, security.owner);
    execFileSync(join(process.env.SystemRoot, "System32", "icacls.exe"), [path, "/grant", "*S-1-1-0:(R)"], { windowsHide: true, stdio: "pipe" });
  } else chmodSync(path, 0o644);
  assert.throws(() => assertPrivatePathSync(path), /PRIVATE_PATH_PERMISSION_INVALID/);
  restrictPrivatePathSync(path);
  assertPrivatePathSync(path);
});
