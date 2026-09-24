import assert from "node:assert/strict";
import { test } from "node:test";
import { abbreviateLicenseIdentifier, formatRelativeTime, licenseDisplayName, maskIdentifier } from "../src/lib/license-display.ts";
import { licenseNavigation, orderLicenseRecords } from "../src/lib/license-navigation.ts";
import { deriveUloMicros, shareLabel } from "../src/lib/license-share.ts";

test("license display helpers mask only the on-screen identifier", () => {
  const id = "0x5d54b764fa34430175b6cfc693b5e2e7ea225b8a3ec3d8353e6b1d6f64ba11b0";
  assert.equal(maskIdentifier(id, true), "0x5d54b7…ba11b0");
  assert.equal(maskIdentifier(id, false), id);
  assert.equal(maskIdentifier("short", true), "short");
  assert.equal(maskIdentifier(null, true), "—");
});

test("unnamed licenses use a four-character prefix and suffix without changing aliases", () => {
  const id = "0x0123456789abcdef";
  assert.equal(abbreviateLicenseIdentifier(id), "0x01…cdef");
  assert.equal(abbreviateLicenseIdentifier("short"), "short");
  assert.equal(licenseDisplayName(null, id), "0x01…cdef");
  assert.equal(licenseDisplayName("  Primary device  ", id), "Primary device");
  assert.equal(licenseDisplayName("", null), "—");
});

test("relative license times use stable, readable UTC-independent labels", () => {
  const now = Date.parse("2026-09-16T12:00:00.000Z");
  assert.equal(formatRelativeTime("2026-09-16T11:59:40.000Z", now), "just now");
  assert.equal(formatRelativeTime("2026-09-16T11:42:00.000Z", now), "18m ago");
  assert.equal(formatRelativeTime("2026-09-16T15:00:00.000Z", now), "in 3h");
  assert.equal(formatRelativeTime("not-a-date", now), "—");
});

test("license detail navigation is deterministic and bounded", () => {
  const records = [
    { id: "z", alias: "Zulu" },
    { id: "a", alias: "Alpha" },
    { id: "b", alias: "Alpha" },
  ];
  assert.deepEqual(orderLicenseRecords(records).map(row => row.id), ["a", "b", "z"]);
  const result = licenseNavigation(records, "b");
  assert.equal(result.position, 2);
  assert.equal(result.total, 3);
  assert.equal(result.previous?.id, "a");
  assert.equal(result.next?.id, "z");
  const filteredOrder = licenseNavigation([records[2], records[0]], "z", { preserveOrder: true });
  assert.equal(filteredOrder.position, 2);
  assert.equal(filteredOrder.previous?.id, "b");
  assert.equal(licenseNavigation(records, "missing").position, 0);
});

test("ULO values are explicit estimates derived with integer share math", () => {
  const split = { unoPercentage: 45, uloPercentage: 55, source: "active-lease" };
  assert.equal(deriveUloMicros("4500000", split)?.toString(), "5500000");
  assert.equal(deriveUloMicros("1", split)?.toString(), "1");
  assert.equal(deriveUloMicros("100", { ...split, unoPercentage: 0 }), null);
  assert.match(shareLabel("uno", split), /provider reported/);
  assert.match(shareLabel("ulo", split), /estimate/);
});
