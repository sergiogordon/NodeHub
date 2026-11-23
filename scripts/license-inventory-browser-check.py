"""Browser check for the account-wide license inventory at 5,005 licenses.

`scripts/license-index-benchmark.mjs` measures the provider walk and the durable
writes on Node with real SQLite. It cannot measure the browser half: the first
paint a partial prefix buys, whether search answers while detailed metadata is
still arriving, and whether the table stays inside the viewport at the four
widths this product is designed for.

This script drives the Licenses page against a local fixture BFF and answers
that half. It intercepts the inventory and index-progress routes with a
synthetic 5,005-license account, sized to the real 100-row provider cap, and runs
the two arrangements the server can serve:

  * `cold` - no complete snapshot yet, so the read answers a contiguous prefix
    under a `building` coverage and the page polls until the row-complete
    snapshot arrives;
  * `refresh` - a complete snapshot inside its refresh interval that is being
    rebuilt behind the answer, so the rows are served as-is while the compact
    progress route reports the enrichment.

Every other route stays the fixture server's, so the shell, session, and layout
under test are the app's own.

Run against a local Vite server plus a `BFF_MODE=fixture BFF_DEMO_SESSION=1` BFF:

    npm run dev:bff:demo &
    npm run dev &
    python3 scripts/license-inventory-browser-check.py

Set `NODEHUB_TEST_LICENSE_ONLY=1` to run just the Licenses inventory cold and
refresh scenarios, including reward-share calculations at all four widths.

Outputs `artifacts/license-inventory-browser/report.json` and one screenshot per
scenario and width. The check refuses non-loopback origins: it is a fixture pass,
never a signed-in provider read.
"""

import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("NODEHUB_TEST_URL", "http://127.0.0.1:5173")
if urlparse(BASE).hostname not in ("127.0.0.1", "localhost"):
    raise RuntimeError("This fixture check refuses non-loopback origins")

OUT = Path(os.getenv("NODEHUB_TEST_OUT", "artifacts/license-inventory-browser"))
OUT.mkdir(parents=True, exist_ok=True)
LICENSE_INVENTORY_ONLY = os.getenv("NODEHUB_TEST_LICENSE_ONLY") == "1"

WIDTHS = [375, 768, 1280, 1440]
HEIGHT = 900
TOTAL = 5005
# The cold read answers a contiguous prefix, the way a resumable durable build
# answers before it reaches the provider's own total.
PREFIX = 500
POLL_MS = 250
READY_AFTER_POLLS = 6
NODE_NAMES = ["Northstar", "Harbor", "Summit", "Cedar", "Orbit"]
STAMP = "2026-09-22T16:00:00.000Z"
# The shared directory search answers `building` here while the account-wide
# index is still being assembled, which is the state Nodes, License Pass and
# Messages have to render honestly.
SEARCH_PREFIX = 500


def alias_for(index):
    return f"{NODE_NAMES[index // 1001]} \u00b7 License {index + 1:04d}"


def license_id(index):
    return f"0x{index:040x}"


ALL_ROWS = [
    {
        "id": license_id(index),
        "alias": alias_for(index),
        "isLeased": index % 2 == 0,
        "isBound": index % 3 == 0,
        "flagged": index % 501 == 0,
        "inTransit": False,
        "isOnline": index % 4 == 0,
        "uptime": 0.8 + (index % 200) / 1000,
        "nodeId": f"node-{index // 1001}",
        "deviceName": f"device-{index % 97}",
        "attested": index % 5 == 0,
        "distribution": (
            {"unoPercentage": 40, "uloPercentage": 60, "source": "active-lease"}
            if index == 0
            else {"unoPercentage": 50, "uloPercentage": 50, "source": "license-default"}
            if index == 1
            else None
            if index == 2
            else {"unoPercentage": 45, "uloPercentage": 55, "source": "license-default"}
        ),
    }
    for index in range(TOTAL)
]

PERFORMANCE_ROWS = [
    {
        "licenseId": license_id(index),
        "nodeId": f"node-{index // 1001}",
        "alias": alias_for(index),
        "leased": index % 2 == 0,
        "bound": index % 3 == 0,
        "flagged": index % 501 == 0,
        "uptime7d": 0.8 + (index % 200) / 1000,
        "ups24hMicros": 10_000_000 if index == 0 else 20_000_000 if index == 1 else 30_000_000 if index == 2 else index + 1,
        "ups7dMicros": 70_000_000 if index == 0 else index + 1,
        "ups30dMicros": 300_000_000 if index == 0 else index + 1,
        "upsAllMicros": 500_000_000 if index == 0 else index + 1,
    }
    for index in range(TOTAL)
]


def counts_for(prefix_rows):
    return {
        "all": len(prefix_rows),
        "reporting": len(prefix_rows),
        "leased": sum(1 for row in prefix_rows if row["isLeased"]),
        "bound": sum(1 for row in prefix_rows if row["isBound"]),
        "flagged": sum(1 for row in prefix_rows if row["flagged"]),
        "transit": sum(1 for row in prefix_rows if row["inTransit"]),
    }


# The measurement starts at the document, not at the first Playwright call, so
# `firstRowMs` is the time from navigation start to the first mounted inventory
# row, which is the number a user experiences.
INIT_SCRIPT = """
(() => {
  window.__lic = { firstRowMs: null, completeMs: null };
  const started = performance.now();
  const observer = new MutationObserver(() => {
    const state = window.__lic;
    if (state.firstRowMs === null && document.querySelector('[role="row"][aria-rowindex]:not([aria-rowindex="1"])')) {
      state.firstRowMs = performance.now() - started;
    }
    if (state.completeMs === null && document.body && /5,005 of 5,005 licenses shown/.test(document.body.innerText)) {
      state.completeMs = performance.now() - started;
    }
  });
  observer.observe(document, { childList: true, subtree: true, characterData: true });
})();
"""


def envelope(route, data, state="ok"):
    return {
        "version": 1,
        "route": route,
        "state": state,
        "data": data,
        "sources": [{"id": "licenses.list", "state": "ok"}],
    }


def inventory_body(prefix_rows, coverage):
    state = coverage["state"]
    return envelope(
        "/api/licenses/inventory",
        {
            "source": "synthetic-fixture",
            "licenses": prefix_rows,
            "summary": None,
            "groups": [],
            "groupsError": None,
            "activationCredits": None,
            "providerTotal": TOTAL,
            "indexedAt": STAMP if state == "complete" else None,
            "coverage": coverage,
            "counts": counts_for(prefix_rows),
            "fetchedAt": STAMP,
        },
        state="ok" if state == "complete" else "partial",
    )


def building_coverage():
    return {
        "state": "building",
        "strategy": "provider-pages",
        "indexedCount": PREFIX,
        "providerTotal": TOTAL,
        "indexedAt": None,
        "detailsComplete": False,
    }


def complete_coverage(indexing=None):
    coverage = {
        "state": "complete",
        "strategy": "provider-pages",
        "indexedCount": TOTAL,
        "providerTotal": TOTAL,
        "indexedAt": STAMP,
        "detailsComplete": indexing is None,
        "metadataComplete": indexing is None,
    }
    if indexing is not None:
        coverage["indexing"] = indexing
    return coverage


def install_routes(page, state, scenario):
    """Serve the two arrangements the server can answer with."""

    def handle_inventory(route):
        state["inventoryCalls"] += 1
        first = state["inventoryCalls"] == 1
        if first and scenario == "cold":
            body = inventory_body(ALL_ROWS[:PREFIX], building_coverage())
        elif first and scenario == "refresh":
            body = inventory_body(ALL_ROWS, complete_coverage({"indexedCount": PREFIX, "providerTotal": TOTAL}))
        else:
            body = inventory_body(ALL_ROWS, complete_coverage())
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    def handle_progress(route):
        state["polls"] += 1
        ready = state["polls"] >= READY_AFTER_POLLS
        body = envelope(
            "/api/licenses/index",
            {
                "source": "synthetic-fixture",
                "phase": "ready" if ready else "indexing",
                "indexedCount": TOTAL if ready else min(TOTAL, PREFIX + state["polls"] * 800),
                "providerTotal": TOTAL,
                "indexedAt": STAMP if ready else None,
                "detailsComplete": ready,
                "pollAfterMs": None if ready else POLL_MS,
                "fetchedAt": STAMP,
            },
        )
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    def handle_performance(route):
        state["performanceCalls"] = state.get("performanceCalls", 0) + 1
        fetched_at = "2026-09-24T16:00:00.000Z"
        body = envelope(
            "/api/statistics/fleet-performance",
            {
                "source": "synthetic-fixture",
                "totalLicenses": TOTAL,
                "coverage": "complete",
                "startedAt": STAMP,
                "fetchedAt": fetched_at,
                "rows": PERFORMANCE_ROWS,
            },
        )
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    # The 24H view sums allocation rows for the last full UTC day, so the stub
    # answers that read with the same per-license amounts.
    def handle_day_rewards(route):
        stamp = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%dT12:00:00.000Z")
        allocations = [
            {"id": f"allocation-{index}", "taskKey": None, "licenseId": row["licenseId"], "createdAt": stamp, "amountMicros": str(row["ups24hMicros"]), "availableAt": None, "completedAt": stamp}
            for index, row in enumerate(PERFORMANCE_ROWS)
        ]
        body = envelope(
            "/api/rewards/task-allocations",
            {"state": "ready", "source": "synthetic-fixture", "allocations": allocations, "page": 1, "pageCount": 1, "totalCount": len(allocations), "truncated": False, "nextPage": None},
        )
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    page.route("**/api/rewards/task-allocations*export=1*", handle_day_rewards)
    page.route("**/api/licenses/inventory*", handle_inventory)
    page.route("**/api/licenses/index*", handle_progress)
    page.route("**/api/statistics/fleet-performance*", handle_performance)


def set_search(page, text):
    page.evaluate(
        """
        (text) => {
          const input = document.querySelector('input[name="license-search"]');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          setter.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        """,
        text,
    )


def measure_search(page, text, expected):
    """Type into the inventory search and return the filter latency in ms."""
    return page.evaluate(
        """
        async ({ text, expected }) => {
          const input = document.querySelector('input[name="license-search"]');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          const started = performance.now();
          setter.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const deadline = started + 5000;
          const read = () => (document.body.innerText.match(/[\\d,]+ of [\\d,]+ licenses shown/) || [""])[0];
          while (performance.now() < deadline) {
            const shown = read();
            if (shown.startsWith(expected)) return { ms: performance.now() - started, shown };
            await new Promise(requestAnimationFrame);
          }
          throw new Error(`search ${text} never reached ${expected}; saw ${read()}`);
        }
        """,
        {"text": text, "expected": expected},
    )


def measure_chip(page, label, expected):
    return page.evaluate(
        """
        async ({ label, expected }) => {
          const chip = [...document.querySelectorAll("button")].find(node => node.textContent.trim().startsWith(label));
          const started = performance.now();
          chip.click();
          const deadline = started + 5000;
          const read = () => (document.body.innerText.match(/[\\d,]+ of [\\d,]+ licenses shown/) || [""])[0];
          while (performance.now() < deadline) {
            const shown = read();
            if (shown.startsWith(expected)) return { ms: performance.now() - started, shown };
            await new Promise(requestAnimationFrame);
          }
          throw new Error(`chip ${label} never reached ${expected}; saw ${read()}`);
        }
        """,
        {"label": label, "expected": expected},
    )


def snapshot_layout(page):
    return page.evaluate(
        """
        () => {
          const text = document.body.innerText;
          // The progress line is split across elements and the stat cards also
          // read "Indexing", so match the one line that names the row counts.
          const flat = text.replace(/\\s+/g, " ").trim();
          const progress = flat.match(/Indexing [\\d,]+ of [\\d,]+ licenses[^.]*\\./);
          return {
            firstRowMs: window.__lic.firstRowMs,
            completeMs: window.__lic.completeMs,
            status: progress ? progress[0] : null,
            shown: (text.match(/[\\d,]+ of [\\d,]+ licenses shown/) || [null])[0],
            rowcount: document.querySelector('[aria-rowcount]')?.getAttribute('aria-rowcount') ?? null,
            mounted: document.querySelectorAll('[role="row"][aria-rowindex]').length,
            overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        }
        """
    )


def open_scenario(browser, width, scenario):
    state = {"inventoryCalls": 0, "polls": 0}
    context = browser.new_context(viewport={"width": width, "height": HEIGHT})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(INIT_SCRIPT)
    install_routes(page, state, scenario)
    page.goto(f"{BASE}/#/licenses", wait_until="domcontentloaded")
    return context, page, state, errors


def search_body(matches, state_name):
    building = state_name == "building"
    return envelope(
        "/api/licenses/search",
        {
            "source": "synthetic-fixture",
            "query": "orbit",
            "licenses": matches,
            "pagination": {
                "page": 1,
                "pageSize": 100,
                "returnedCount": len(matches),
                "totalCount": TOTAL,
                "nextPage": None,
                "unavailable": False,
            },
            "counts": counts_for(matches),
            "coverage": {
                "state": state_name,
                "indexedCount": SEARCH_PREFIX if building else TOTAL,
                "providerTotal": TOTAL,
                "indexedAt": None if building else STAMP,
            },
            "fetchedAt": STAMP,
        },
        state="partial" if building else "ok",
    )


def open_shared_scenario(browser, width, route_hash, snapshot="complete"):
    """Open a workspace whose license search reads the shared account index.

    Every page here reads the same account index. The search answers a
    `building` coverage while detailed metadata is still arriving, which is the
    state the pages have to render honestly. Pages that keep a complete
    snapshot of their own get one, so their local filtering is what the check
    exercises rather than a rebuild.
    """
    state = {"searches": 0, "inventoryCalls": 0}
    context = browser.new_context(viewport={"width": width, "height": HEIGHT})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # The live directory deliberately returns no search rows while its durable
    # index is building. The page keeps its already-returned performance rows
    # visible, so the fixture must not leak rows beyond the reported prefix.
    matches = []

    def handle_search(route):
        state["searches"] += 1
        body = search_body(matches, "building")
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    def handle_inventory(route):
        state["inventoryCalls"] += 1
        if snapshot == "complete":
            body = inventory_body(ALL_ROWS, complete_coverage())
        else:
            body = inventory_body(ALL_ROWS[:PREFIX], building_coverage())
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    page.route("**/api/licenses/search*", handle_search)
    page.route("**/api/licenses/inventory*", handle_inventory)
    page.goto(f"{BASE}/#{route_hash}", wait_until="domcontentloaded")
    return context, page, state, errors


def type_search(page, selector, text):
    # The workspace mounts after the shell, so the field can lag the document.
    # Wait for it rather than evaluating against a null node.
    page.wait_for_selector(selector, timeout=20000)
    page.evaluate(
        """
        ({ selector, text }) => {
          const input = document.querySelector(selector);
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          setter.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        """,
        {"selector": selector, "text": text},
    )


def run_shared(browser, width, report):
    """The shared index on Nodes, License Pass and Messages, at one width.

    Each page reads the same account index. What matters is that a build in
    progress is named as progress and never rendered as an empty account, and
    that a page holding a complete snapshot keeps filtering locally instead of
    waiting for the index.
    """
    run = {"scenario": "shared", "width": width}

    def record_page_errors(name, errors):
        report["checks"].append({"scenario": "shared", "width": width, "name": name, "ok": not errors, "errors": errors[:3]})

    # --- Nodes: fleet search against a building index -----------------------
    context, page, state, errors = open_shared_scenario(browser, width, "/nodes")
    type_search(page, 'input[name="nodes-search"]', "Orbit")
    progress = page.get_by_text(f"Indexing {SEARCH_PREFIX} of 5,005", exact=False)
    progress.wait_for(state="visible", timeout=15000)
    nodes_text = page.inner_text("body")
    run["nodesSearches"] = state["searches"]
    report["checks"].append(
        {
            "scenario": "shared",
            "width": width,
            "name": "Nodes names the building index over the rows already on screen",
            "ok": "current rows remain visible" in nodes_text,
            "searches": state["searches"],
        }
    )
    record_page_errors("Nodes reports uncaught page errors", errors)
    report["checks"].append(
        {
            "scenario": "shared",
            "width": width,
            "name": "Nodes never reports a building index as an empty fleet",
            "ok": "No indexed licenses match these filters." not in nodes_text,
        }
    )
    page.screenshot(path=str(OUT / f"shared-nodes-{width}.png"), full_page=False)
    context.close()

    # --- Messages: conversation target search against the same index --------
    context, page, state, errors = open_shared_scenario(browser, width, "/messages")
    type_search(page, 'input[name="message-search"]', "Orbit")
    results = page.locator("#message-target-results")
    results.wait_for(state="visible", timeout=15000)
    expect(results).to_have_attribute("aria-busy", "true", timeout=15000)
    message_text = results.inner_text()
    run["messageSearches"] = state["searches"]
    report["checks"].append(
        {
            "scenario": "shared",
            "width": width,
            "name": "Messages marks a building index busy instead of empty",
            "ok": "No matching operators." not in message_text,
            "text": message_text[:80],
        }
    )
    record_page_errors("Messages reports uncaught page errors", errors)
    page.screenshot(path=str(OUT / f"shared-messages-{width}.png"), full_page=False)
    context.close()

    # --- License Pass: the snapshot keeps filtering locally -----------------
    context, page, state, errors = open_shared_scenario(browser, width, "/license-pass")
    expect(page.get_by_role("list", name="Dispenser pool inventory")).to_be_visible(timeout=20000)
    type_search(page, 'input[name="pool-search"]', "Orbit")
    pool = page.get_by_role("list", name="Dispenser pool inventory")
    expect(pool.get_by_text("Orbit", exact=False).first).to_be_visible(timeout=5000)
    run["licensePassSearches"] = state["searches"]
    report["checks"].append(
        {
            "scenario": "shared",
            "width": width,
            "name": "License Pass filters its loaded snapshot without waiting for the index",
            "ok": state["searches"] == 0,
            "searches": state["searches"],
        }
    )
    record_page_errors("License Pass reports uncaught page errors", errors)
    page.screenshot(path=str(OUT / f"shared-license-pass-{width}.png"), full_page=False)
    context.close()

    report["runs"].append(run)


def check_layout(name, width, report, layout, ok):
    report["checks"].append({"scenario": name, "width": width, "name": "layout stays inside the viewport", "ok": ok, "overflowPx": layout["overflowPx"]})


def verify_reward_share_views(page, width, report, state, errors):
    essential_cookies = page.get_by_role("button", name="Continue with essential cookies")
    if essential_cookies.count():
        essential_cookies.click()
    options = page.get_by_role("button", name="Table options")
    options.click()
    menu = page.get_by_role("dialog", name="License table options")
    refresh_scan = menu.get_by_role("button", name="Refresh fleet scan", exact=True)
    refresh_scan.click()
    expect(refresh_scan).to_have_attribute("title", re.compile(r"^Full fleet · received "), timeout=30000)
    page.keyboard.press("Escape")
    expect(options).to_be_focused()
    set_search(page, alias_for(0))
    expect(page.get_by_text("1 of 5,005 licenses shown", exact=False)).to_be_visible(timeout=10000)
    row = page.locator('[aria-label="License inventory table"] [role="row"][aria-rowindex="2"]')
    reward_cell = row.locator('[role="cell"]').nth(4)
    reward_cell.scroll_into_view_if_needed()
    options.click()
    view = menu.get_by_role("group", name="Reward earnings view")

    view.get_by_role("button", name="UNO", exact=True).click()
    expect(reward_cell).to_contain_text("$10.00")
    expect(reward_cell).to_contain_text("UNO")
    expect(reward_cell).not_to_contain_text("ULO est.")
    report["checks"].append({
        "scenario": "reward-views", "width": width,
        "name": "UNO view keeps the provider-reported value",
        "ok": "$10.00" in reward_cell.inner_text() and "ULO est." not in reward_cell.inner_text(),
        "cell": reward_cell.inner_text(),
    })

    view.get_by_role("button", name="ULO", exact=True).click()
    expect(reward_cell).to_contain_text("$15.00")
    expect(reward_cell).to_contain_text("$25.00")
    report["checks"].append({
        "scenario": "reward-views", "width": width,
        "name": "ULO view estimates from the 40/60 split and includes the combined total",
        "ok": "ULO est." in reward_cell.inner_text() and "Total" in reward_cell.inner_text() and "$15.00" in reward_cell.inner_text() and "$25.00" in reward_cell.inner_text(),
        "cell": reward_cell.inner_text(),
    })

    view.get_by_role("button", name="Both", exact=True).click()
    expect(reward_cell).to_contain_text("$10.00")
    expect(reward_cell).to_contain_text("$15.00")
    expect(reward_cell).to_contain_text("$25.00")
    window = menu.get_by_role("group", name="Reward window")
    for label, amounts in (
        ("7D", ("$70.00", "$105.00", "$175.00")),
        ("30D", ("$300.00", "$450.00", "$750.00")),
        ("All", ("$500.00", "$750.00", "$1,250.00")),
    ):
        window.get_by_role("button", name=label, exact=True).click()
        for amount in amounts:
            expect(reward_cell).to_contain_text(amount)
        report["checks"].append({
            "scenario": "reward-views", "width": width,
            "name": f"{label} window estimates use that same provider reward window",
            "ok": all(amount in reward_cell.inner_text() for amount in amounts),
            "cell": reward_cell.inner_text(),
        })
    window.get_by_role("button", name="24H", exact=True).click()
    for amount in ("$10.00", "$15.00", "$25.00"):
        expect(reward_cell).to_contain_text(amount)
    both_cell = reward_cell.inner_text()
    page.keyboard.press("Escape")
    layout = snapshot_layout(page)
    check_layout("reward-views", width, report, layout, layout["overflowPx"] <= 1)
    page.screenshot(path=str(OUT / f"reward-views-{width}.png"), full_page=True)
    report["checks"].append({
        "scenario": "reward-views", "width": width,
        "name": "Both view shows UNO, estimated ULO, and their sum",
        "ok": "UNO" in reward_cell.inner_text() and "ULO est." in reward_cell.inner_text() and "Total" in reward_cell.inner_text() and all(amount in reward_cell.inner_text() for amount in ("$10.00", "$15.00", "$25.00")),
        "cell": reward_cell.inner_text(),
    })

    set_search(page, "")
    measure_chip(page, "All returned", "5,005 of")
    set_search(page, alias_for(1))
    expect(page.get_by_text("1 of 5,005 licenses shown", exact=False)).to_be_visible(timeout=10000)
    row = page.locator('[aria-label="License inventory table"] [role="row"][aria-rowindex="2"]')
    expect(row).to_contain_text(alias_for(1))
    reward_cell = row.locator('[role="cell"]').nth(4)
    reward_cell.scroll_into_view_if_needed()
    for amount in ("$20.00", "$40.00"):
        expect(reward_cell).to_contain_text(amount)
    report["checks"].append({
        "scenario": "reward-views", "width": width,
        "name": "a license-default 50/50 split also produces the expected ULO estimate and total",
        "ok": "ULO est." in reward_cell.inner_text() and all(amount in reward_cell.inner_text() for amount in ("$20.00", "$40.00")),
        "cell": reward_cell.inner_text(),
    })

    set_search(page, alias_for(2))
    expect(page.get_by_text("1 of 5,005 licenses shown", exact=False)).to_be_visible(timeout=10000)
    row = page.locator('[aria-label="License inventory table"] [role="row"][aria-rowindex="2"]')
    expect(row).to_contain_text(alias_for(2))
    reward_cell = row.locator('[role="cell"]').nth(4)
    reward_cell.scroll_into_view_if_needed()
    expect(reward_cell).to_contain_text("ULO est.")
    expect(reward_cell).to_contain_text("Total")
    missing_split_cell = reward_cell.inner_text()
    report["checks"].append({
        "scenario": "reward-views", "width": width,
        "name": "missing license split leaves ULO and total unavailable",
        "ok": "ULO est.\n—" in missing_split_cell and "Total\n—" in missing_split_cell and "$30.00" in missing_split_cell,
        "cell": missing_split_cell,
    })
    report["runs"].append({
        "scenario": "reward-views", "width": width,
        "performanceCalls": state.get("performanceCalls", 0),
        "bothCell": both_cell,
        "overflowPx": layout["overflowPx"],
        "errors": errors,
        "screenshot": str(OUT / f"reward-views-{width}.png"),
    })


def verify_scroll_filter_continuity(page, width, report):
    table = page.get_by_role("table", name="License inventory table")
    search = page.get_by_role("searchbox", name="Search all licenses by alias, ID, node, or device")
    set_search(page, "")
    page.get_by_role("group", name="Filter licenses by status").get_by_role("button", name="All", exact=False).click()
    expect(table).to_have_attribute("aria-rowcount", "5006")
    selected = table.locator('.license-row input[type="checkbox"]').first
    selected.check()
    for query in ["Orbit", "Harbor", "Orbit"]:
        table.evaluate("el => { el.scrollTop = el.scrollHeight - el.clientHeight; }")
        page.wait_for_function("Number(document.querySelector('.license-row')?.getAttribute('aria-rowindex')) > 100")
        search.fill(query)
        expect(table).to_have_attribute("aria-rowcount", "1002")
        page.wait_for_function("document.querySelector('.license-table-wrap').scrollTop === 0")
        expect(table.locator('.license-row').first).to_have_attribute("aria-rowindex", "2")
        expect(search).to_be_focused()
        expect(page.locator(".license-bulk-summary")).to_contain_text("1 selected")
    search.fill("no-license-matches-this-query")
    expect(table).to_have_attribute("aria-rowcount", "1")
    expect(page.get_by_text("No returned licenses match these filters.", exact=True)).to_be_visible()
    page.get_by_role("button", name="Clear license filters", exact=True).click()
    expect(table).to_have_attribute("aria-rowcount", "5006")
    expect(table.locator('.license-row input[type="checkbox"]').first).to_be_checked()
    table.evaluate("el => { el.scrollTop = el.scrollHeight - el.clientHeight; }")
    page.wait_for_function("Number(document.querySelector('.license-row')?.getAttribute('aria-rowindex')) > 100")
    page.get_by_role("combobox", name="Sort licenses", exact=True).select_option("alias")
    page.wait_for_function("document.querySelector('.license-table-wrap').scrollTop === 0")
    expect(table.locator('.license-row').first).to_have_attribute("aria-rowindex", "2")
    page.get_by_role("button", name="Clear license selection", exact=True).click()
    report["checks"].append({"scenario": "cold", "width": width, "name": "deep scroll search and sort reset, repeated filters retain focus and hidden selection, empty results recover", "ok": True})


def run_cold(browser, width, report):
    context, page, state, errors = open_scenario(browser, width, "cold")
    # The partial answer names the rows it already holds, not an account-wide
    # count it has not finished reading.
    expect(page.get_by_text(f"Indexing {PREFIX} of 5,005", exact=False)).to_be_visible(timeout=15000)
    partial = snapshot_layout(page)
    report["checks"].append(
        {
            "scenario": "cold",
            "width": width,
            "name": "prefix paints rows before the account-wide snapshot lands",
            "ok": bool(partial["firstRowMs"]) and partial["mounted"] > 1,
            "firstRowMs": partial["firstRowMs"],
            "mounted": partial["mounted"],
        }
    )
    report["checks"].append(
        {
            "scenario": "cold",
            "width": width,
            "name": "prefix coverage is labelled partial",
            "ok": bool(partial["status"]) and "5,005" in partial["status"] and partial["shown"] == f"{PREFIX} of {PREFIX} licenses shown",
            "status": partial["status"],
            "shown": partial["shown"],
        }
    )
    # Search answers from the rows already indexed, not from the whole account
    # the build has not finished reading.
    pending = measure_search(page, alias_for(42), "1 of")
    report["checks"].append(
        {
            "scenario": "cold",
            "width": width,
            "name": "alias search answers from the pending prefix",
            "ok": pending["ms"] < 1000,
            **pending,
        }
    )
    set_search(page, "")

    expect(page.get_by_text("5,005 of 5,005 licenses shown", exact=False)).to_be_visible(timeout=30000)
    complete = snapshot_layout(page)
    report["checks"].append(
        {
            "scenario": "cold",
            "width": width,
            "name": "complete snapshot declares the account-wide row count",
            "ok": complete["rowcount"] == str(TOTAL + 1),
            "rowcount": complete["rowcount"],
        }
    )
    report["checks"].append(
        {
            "scenario": "cold",
            "width": width,
            "name": "virtualization bounds the mounted rows",
            "ok": complete["mounted"] < 60,
            "mounted": complete["mounted"],
        }
    )
    check_layout("cold", width, report, complete, complete["overflowPx"] <= 1)
    page.screenshot(path=str(OUT / f"cold-{width}.png"), full_page=False)

    verify_scroll_filter_continuity(page, width, report)

    warm_alias = measure_search(page, alias_for(4999), "1 of")
    report["checks"].append(
        {"scenario": "cold", "width": width, "name": "warm alias search answers across the complete index", "ok": warm_alias["ms"] < 500, **warm_alias}
    )
    warm_id = measure_search(page, license_id(4998), "1 of")
    report["checks"].append(
        {"scenario": "cold", "width": width, "name": "warm license ID search answers across the complete index", "ok": warm_id["ms"] < 500, **warm_id}
    )
    set_search(page, "")
    warm_chip = measure_chip(page, "Leased", "2,503 of")
    report["checks"].append(
        {"scenario": "cold", "width": width, "name": "warm status filter answers locally", "ok": warm_chip["ms"] < 500, **warm_chip}
    )

    verify_reward_share_views(page, width, report, state, errors)

    report["runs"].append(
        {
            "scenario": "cold",
            "width": width,
            "firstRowMs": round(partial["firstRowMs"], 1) if partial["firstRowMs"] else None,
            "completeMs": round(complete["completeMs"], 1) if complete["completeMs"] else None,
            "pendingAliasSearchMs": round(pending["ms"], 1),
            "warmAliasSearchMs": round(warm_alias["ms"], 1),
            "warmIdSearchMs": round(warm_id["ms"], 1),
            "warmFilterMs": round(warm_chip["ms"], 1),
            "mountedRows": complete["mounted"],
            "inventoryCalls": state["inventoryCalls"],
            "polls": state["polls"],
            "errors": errors,
        }
    )
    report["checks"].append({"scenario": "cold", "width": width, "name": "Cold inventory reports uncaught page errors", "ok": not errors, "errors": errors[:3]})
    context.close()


def run_refresh(browser, width, report):
    context, page, state, errors = open_scenario(browser, width, "refresh")
    # A complete snapshot inside its refresh interval is served as-is: the whole
    # account is searchable while the replacement builds beside the answer.
    expect(page.get_by_text("5,005 of 5,005 licenses shown", exact=False)).to_be_visible(timeout=15000)
    served = snapshot_layout(page)
    report["checks"].append(
        {
            "scenario": "refresh",
            "width": width,
            "name": "stale snapshot keeps the whole account on screen",
            "ok": served["rowcount"] == str(TOTAL + 1) and bool(served["status"]) and "5,005" in served["status"],
            "rowcount": served["rowcount"],
            "status": served["status"],
            "firstRowMs": served["firstRowMs"],
        }
    )
    # The rebuild is reported as progress beside the answer, and the compact
    # progress route is the read that carries it.
    expect(page.get_by_text("Indexing", exact=False).first).to_be_visible(timeout=10000)
    # Capture the arrangement this scenario is about: the whole account on
    # screen with the replacement's progress beside it.
    page.screenshot(path=str(OUT / f"refresh-{width}.png"), full_page=False)
    during = measure_search(page, alias_for(4999), "1 of")
    report["checks"].append(
        {
            "scenario": "refresh",
            "width": width,
            "name": "search answers across the served snapshot while it refreshes",
            "ok": during["ms"] < 500,
            **during,
        }
    )
    set_search(page, "")
    expect(page.get_by_text("Indexing", exact=False).first).to_be_hidden(timeout=30000)
    settled = snapshot_layout(page)
    report["checks"].append(
        {
            "scenario": "refresh",
            "width": width,
            "name": "the promoted replacement settles without dropping rows",
            "ok": settled["rowcount"] == str(TOTAL + 1) and settled["mounted"] < 60,
            "rowcount": settled["rowcount"],
            "mounted": settled["mounted"],
        }
    )
    check_layout("refresh", width, report, settled, settled["overflowPx"] <= 1)
    report["checks"].append(
        {
            "scenario": "refresh",
            "width": width,
            "name": "the refresh read the compact progress route",
            "ok": state["polls"] > 0,
            "polls": state["polls"],
        }
    )

    report["runs"].append(
        {
            "scenario": "refresh",
            "width": width,
            "servedMs": round(served["firstRowMs"], 1) if served["firstRowMs"] else None,
            "refreshSearchMs": round(during["ms"], 1),
            "mountedRows": settled["mounted"],
            "inventoryCalls": state["inventoryCalls"],
            "polls": state["polls"],
            "errors": errors,
        }
    )
    report["checks"].append({"scenario": "refresh", "width": width, "name": "Refresh inventory reports uncaught page errors", "ok": not errors, "errors": errors[:3]})
    context.close()


def main():
    report = {"baseUrl": BASE, "scope": "licenses" if LICENSE_INVENTORY_ONLY else "licenses-and-shared-index", "widths": WIDTHS, "runs": [], "checks": []}
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE") or None)
        try:
            for width in WIDTHS:
                run_cold(browser, width, report)
                run_refresh(browser, width, report)
                if not LICENSE_INVENTORY_ONLY:
                    run_shared(browser, width, report)
        finally:
            browser.close()
    failures = [check for check in report["checks"] if not check["ok"]]
    report["failures"] = len(failures)
    (OUT / "report.json").write_text(json.dumps(report, indent=2))
    print(
        json.dumps(
            {
                "widths": WIDTHS,
                "runs": report["runs"],
                "failures": [f"{check['scenario']}/{check['name']}/{check['width']}" for check in failures],
            },
            indent=2,
        )
    )
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
