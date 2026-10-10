import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, lstatSync, openSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Storage must name a local, fully qualified file. Windows drive-relative,
// UNC/device paths and alternate data streams are not equivalent to a local
// absolute path and must not inherit authority from the process working drive.
export { isAbsoluteStorageFilePath } from "./storage/file-path.mjs";

// JSON travels over stdin; neither paths nor file contents are executable
// shell text. Use the OS PowerShell, not a PATH-selected binary. No secret
// contents cross this boundary, and failure never falls back to permissive ACLs.
const ACL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ($inputData.restrict) {
  if ($inputData.directory) {
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $inheritance = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  } else {
    $acl = New-Object System.Security.AccessControl.FileSecurity
    $inheritance = [System.Security.AccessControl.InheritanceFlags]::None
  }
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', $inheritance, 'None', 'Allow')
  $acl.AddAccessRule($rule)
  if ($inputData.directory) { [System.IO.Directory]::SetAccessControl($inputData.path, $acl) }
  else { [System.IO.File]::SetAccessControl($inputData.path, $acl) }
}
$actual = if ($inputData.directory) { [System.IO.Directory]::GetAccessControl($inputData.path) }
  else { [System.IO.File]::GetAccessControl($inputData.path) }
$rules = @($actual.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {
  @{ sid = $_.IdentityReference.Value; allow = $_.AccessControlType -eq 'Allow'; rights = [int]$_.FileSystemRights; inherited = $_.IsInherited }
})
@{ currentSid = $sid.Value; owner = $actual.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; protected = $actual.AreAccessRulesProtected; rules = $rules } | ConvertTo-Json -Depth 4 -Compress
`;

export function privatePathSecuritySync(path, { restrict = false, directory = false } = {}) {
  if (process.platform !== "win32") return { mode: statSync(path).mode & 0o777 };
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    return JSON.parse(execFileSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", ACL_SCRIPT], {
      input: JSON.stringify({ path, restrict, directory }), encoding: "utf8", windowsHide: true, timeout: 15000, stdio: ["pipe", "pipe", "pipe"],
    }).trim());
  } catch (cause) {
    throw new Error("PRIVATE_PATH_PERMISSION_FAILED", { cause });
  }
}

function isPrivateSecurity(security, directory) {
  return process.platform === "win32"
    ? security.protected && security.owner === security.currentSid && security.rules.length === 1
      && security.rules[0].sid === security.currentSid && security.rules[0].allow
      && !security.rules[0].inherited && security.rules[0].rights === 2032127
    : security.mode === (directory ? 0o700 : 0o600);
}

export function assertPrivatePathSync(path, { directory = false } = {}) {
  if (!isPrivateSecurity(privatePathSecuritySync(path, { directory }), directory)) throw new Error("PRIVATE_PATH_PERMISSION_INVALID");
}

export function restrictPrivatePathSync(path, { directory = false } = {}) {
  if (lstatSync(path).isSymbolicLink()) throw new Error("PRIVATE_PATH_SYMLINK_FORBIDDEN");
  if (process.platform === "win32") {
    if (!isPrivateSecurity(privatePathSecuritySync(path, { restrict: true, directory }), directory)) throw new Error("PRIVATE_PATH_PERMISSION_INVALID");
  }
  else chmodSync(path, directory ? 0o700 : 0o600);
}

// Apply privacy while the exclusive file is still empty, before writing any
// bytes. Atomic-store callers rename this already-private staged file.
export function writePrivateFileSync(path, data) {
  const fd = openSync(path, "wx", 0o600);
  let failure;
  try {
    restrictPrivatePathSync(path);
    writeFileSync(fd, data, { encoding: "utf8" });
  } catch (error) {
    failure = error;
  } finally { closeSync(fd); }
  if (failure) {
    try { unlinkSync(path); } catch { /* retain the original failure */ }
    throw failure;
  }
}
