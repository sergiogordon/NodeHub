import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GUIDE_MAX_BASE64_CHARS,
  GUIDE_MAX_FILE_BYTES,
  GUIDE_UPLOAD_MAX_BODY_BYTES,
  VERCEL_MIDDLEWARE_MAX_REQUEST_BYTES,
} from "./luna-guides.mjs";

test("a maximum-size guide upload fits through the Vercel middleware request limit", () => {
  const maxFile = Buffer.alloc(GUIDE_MAX_FILE_BYTES, 0x41);
  const body = JSON.stringify({
    name: "n".repeat(120),
    mime: "application/pdf",
    idempotencyKey: "k".repeat(64),
    file: maxFile.toString("base64"),
  });
  assert.equal(maxFile.toString("base64").length, GUIDE_MAX_BASE64_CHARS);
  assert.ok(Buffer.byteLength(body) <= GUIDE_UPLOAD_MAX_BODY_BYTES, "max upload must pass the BFF body limit");
  assert.ok(GUIDE_UPLOAD_MAX_BODY_BYTES < VERCEL_MIDDLEWARE_MAX_REQUEST_BYTES, "BFF body limit must stay under Vercel's 4 MB cap");
});

test("the client file-size check matches the server limit", () => {
  const source = readFileSync(new URL("../src/components/luna-guides.tsx", import.meta.url), "utf8");
  const match = /const GUIDE_MAX_FILE_BYTES = ([\d_]+);/.exec(source);
  assert.ok(match, "client constant present");
  assert.equal(Number(match[1].replaceAll("_", "")), GUIDE_MAX_FILE_BYTES);
});
