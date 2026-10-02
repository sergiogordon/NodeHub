import { posix } from "node:path";

// Drive-relative, network/device paths and alternate data streams do not name
// a fully qualified local Windows file. Worker-safe: no filesystem/process API.
export function isAbsoluteStorageFilePath(value, platform = process.platform) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) return false;
  if (platform === "win32") return /^[a-z]:[\\/]/i.test(value)
    && !/[<>"|?*:]|[. ](?:[\\/]|$)/.test(value.slice(2)) && !/[\\/]$/.test(value);
  return posix.isAbsolute(value) && !value.endsWith("/");
}
