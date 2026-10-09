import assert from "node:assert/strict";
import test from "node:test";
import { pageFromHash } from "../src/lib/navigation.ts";
import { SETTINGS_SECTIONS, settingsSectionFromHash } from "../src/lib/settings-navigation.ts";

test("every Settings deep link resolves without changing the primary workspace", () => {
  assert.equal(settingsSectionFromHash("#/settings"), "general");
  assert.equal(settingsSectionFromHash("#/settings/"), "general");
  for (const { id } of SETTINGS_SECTIONS) {
    assert.equal(settingsSectionFromHash(`#/settings/${id}`), id);
    assert.equal(pageFromHash(`#/settings/${id}`), "Settings");
    assert.equal(pageFromHash(`#/settings/${id}?window=7d`), "Settings");
  }
});

test("unknown Settings paths and foreign context do not activate a privileged settings surface", () => {
  for (const hash of ["#/settings/foreign", "#/settings/account/extra", "#/settings/GENERAL", "#/settings/%67eneral", "#/settings/account?wallet=another", "#/settings/account?window=7d&window=30d"]) {
    assert.equal(pageFromHash(hash), "Overview", hash);
  }
});
