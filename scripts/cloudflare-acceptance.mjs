#!/usr/bin/env node
/**
 * Compatibility entrypoint for the retired public-origin acceptance script.
 *
 * The historical staging/production target is gone. This command now runs the
 * local Miniflare harness, and its URL resolver rejects every non-loopback
 * target before the Worker bundle is loaded.
 */
import { writeSync } from "node:fs";
import { acceptanceBaseUrl } from "./local-acceptance-target.mjs";

const baseUrl = acceptanceBaseUrl(process.env.ACCEPT_BASE_URL, process.argv.slice(2)[0]);

// Keep a safe target-printing seam for operators and regression tests. It does
// not construct credentials, read a state file, start workerd, or issue a call.
if (process.env.ACCEPT_PRINT_TARGET === "1") {
  writeSync(1, `=== ${baseUrl} ===\n`);
  process.exit(0);
}

const { runLocalAcceptance } = await import("./cloudflare-local-acceptance.mjs");
const result = await runLocalAcceptance({ baseUrl });
process.exitCode = result.failures === 0 ? 0 : 1;
