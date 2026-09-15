"""Fixture-only product regression pass. Never signs in or sends to Unetwork.

Run against a local Vite server and BFF_MODE=fixture BFF_DEMO_SESSION=1 BFF.
CI uses a normal browser origin. An optional offline harness is only for the
restricted review environment; the report always names which mode was used.
"""
import importlib.util
import json
import os
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

BASE = os.getenv("NODEHUB_TEST_URL", "http://127.0.0.1:5173")
if urlparse(BASE).hostname not in ("127.0.0.1", "localhost"):
    raise RuntimeError("This fixture test refuses non-loopback origins")
OUT = Path(os.getenv("NODEHUB_TEST_OUT", "artifacts/product-browser"))
OUT.mkdir(parents=True, exist_ok=True)
ROUTES = ["overview", "nodes", "rewards", "trends", "insights", "tasks", "dispenser", "messages", "network-incentives", "bridge", "licenses", "security", "settings"]
HARNESS = os.getenv("NODEHUB_OFFLINE_HARNESS")
SCENARIO = r"""(() => {
  const original = window.fetch;
  window.__product = { calls: [], scenario: false, failure: null, searchError: false };
  const licenses = [
    { id: 'fixture-license-1', alias: 'Operator Alpha', isLeased: true, isBound: true },
    { id: 'fixture-license-2', alias: 'Operator Beta', isLeased: true, isBound: true }
  ];
  const envelope = (route, data, sources=[]) => Response.json({version:1,route,state:'ok',data,sources});
  window.fetch = async (path, options={}) => {
    const url = new URL(String(path), 'http://localhost');
    const state = window.__product;
    state.calls.push({path:url.pathname, method:options.method || 'GET'});
    if (!state.scenario) return original(path, options);
    if (url.pathname === '/api/account/status') return Response.json({error:{code:'PROVIDER_TIMEOUT'},requestId:'fixture-summary'}, {status:502});
    if (url.pathname === '/api/licenses') return envelope(url.pathname, {source:'synthetic-fixture',summary:null,groups:[],licenses,pagination:{page:1,pageSize:20,returnedCount:2,totalCount:2,nextPage:null,unavailable:false}});
    if (url.pathname === '/api/licenses/search') {
      if (state.searchError) return Response.json({error:{code:'PROVIDER_TIMEOUT'},requestId:'fixture-search'}, {status:502});
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const rows = licenses.filter(row => (row.alias + row.id).toLowerCase().includes(q));
      return envelope(url.pathname, {source:'synthetic-fixture',query:q,licenses:rows,pagination:{page:1,pageSize:20,returnedCount:rows.length,totalCount:rows.length,nextPage:null,unavailable:false},counts:{all:rows.length,leased:null,bound:null,reporting:null,flagged:null,transit:null},coverage:{state:'complete',strategy:'provider-query',indexedCount:null,providerTotal:rows.length,indexedAt:new Date().toISOString()},fetchedAt:new Date().toISOString()});
    }
    if (url.pathname === '/api/licenses/messaging') {
      if (state.failure) return Response.json({error:{code:state.failure},requestId:'fixture-messaging'}, {status:502});
      const id = url.searchParams.get('licenseId');
      return envelope(url.pathname, {source:'synthetic-fixture',licenseId:id,alias:licenses.find(row=>row.id===id)?.alias,lease:{startAt:'2026-01-01T00:00:00Z',endAt:'2028-01-01T00:00:00Z'},eligibility:{isEligible:true,reason:'OK',myOptedIn:true,theirOptedIn:true},conversation:{createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-09-15T12:00:00Z',isArchived:false,myOptIn:true,theirOptIn:true,hasMore:false,unreadCount:1,messages:[{id:'message-1',body:'Hello, could you help with my rewards?',sentAt:'2026-09-15T12:00:00Z',readAt:null,isMine:false,readState:'unread'}]},fetchedAt:new Date().toISOString()});
    }
    if (url.pathname === '/api/licenses/messaging/send/preview') {
      const body = JSON.parse(options.body);
      return Response.json({version:1,ok:true,state:'preview',confirmationRequired:true,readbackRequired:true,confirmationId:'a'.repeat(43),licenseId:body.licenseId,alias:'Operator Alpha',messageLength:body.body.trim().length,expiresAt:new Date(Date.now()+120000).toISOString(),liveAccepted:false});
    }
    if (options.method && options.method !== 'GET') throw new Error('Unexpected mutation refused by fixture harness');
    return original(path, options);
  };
})();"""

report = {"mode": "offline fixture transport" if HARNESS else "HTTP loopback fixture", "routes": [], "checks": [], "errors": []}

def check(name, condition=True):
    if not condition:
        raise AssertionError(name)
    report["checks"].append(name)

def boot(page, theme, scenario=False):
    init = SCENARIO + ("window.__product.scenario=true;" if scenario else "")
    if HARNESS:
        spec = importlib.util.spec_from_file_location("offline_browser", HARNESS)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.mount(page, theme=theme, init_script=init)
    else:
        page.add_init_script(init)
        page.goto(BASE, wait_until="networkidle")
    expect(page.get_by_role("button", name="Exit demo session")).to_be_visible(timeout=10000)

def navigate(page, route):
    page.evaluate("route => { location.hash = '#/' + route }", route)
    expect(page.locator("main h1")).to_have_text(route.replace("-", " "), ignore_case=True)
    page.wait_for_timeout(350)

try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**({"executable_path": os.environ["CHROMIUM_PATH"]} if os.getenv("CHROMIUM_PATH") else {}), args=["--no-sandbox"])
        for theme in ("dark", "light"):
            for width in (375, 768, 1280, 1440):
                context = browser.new_context(viewport={"width":width,"height":900}, color_scheme=theme, reduced_motion="reduce")
                page = context.new_page()
                page.on("pageerror", lambda error: report["errors"].append(str(error)))
                boot(page, theme)
                for route in ROUTES:
                    navigate(page, route)
                    check(f"{route}/{width}/{theme}: one page heading", page.locator("main h1").count() == 1)
                    check(f"{route}/{width}/{theme}: no page overflow", page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
                    unnamed = page.locator("main button").evaluate_all("elements => elements.filter(el=>el.getClientRects().length && ![el.getAttribute('aria-label'),el.getAttribute('title'),el.textContent].some(text=>text?.trim())).length")
                    check(f"{route}/{width}/{theme}: named buttons", unnamed == 0)
                    report["routes"].append({"route":route,"width":width,"theme":theme,"height":page.locator("main").evaluate("el=>el.scrollHeight")})
                    page.screenshot(path=str(OUT / f"{route}-{width}-{theme}.png"), full_page=True)
                if width < 1024:
                    page.get_by_role("button", name="Open navigation").click()
                    expect(page.get_by_role("dialog", name="Navigation")).to_be_visible()
                    page.keyboard.press("Escape")
                    expect(page.get_by_role("dialog", name="Navigation")).not_to_be_visible()
                    check(f"{width}/{theme}: mobile navigation opens and Escape closes")
                context.close()
        for width in (375, 1440):
            context = browser.new_context(viewport={"width":width,"height":1000}, color_scheme="dark", reduced_motion="reduce")
            page = context.new_page()
            page.on("pageerror", lambda error: report["errors"].append(str(error)))
            boot(page, "dark", scenario=True)
            navigate(page, "messages")
            expect(page.get_by_role("button", name="Operator Alpha", exact=False)).to_be_visible()
            check(f"{width}: account summary failure does not block messaging")
            # A failed account read must surface as a failure, not as a silently
            # successful empty summary.
            expect(page.get_by_text("Account-level signals are unavailable right now", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Retry account summary")).to_be_visible()
            check(f"{width}: account summary failure is surfaced with a retry")
            search = page.get_by_role("searchbox", name="Search all licenses by alias or ID")
            search.fill("Alpha")
            # Enter only selects when the directory search has settled on exactly one
            # result, so wait for the settled status before pressing it. Asserting on
            # the result list here would pass trivially while the read is still in
            # flight and make the Enter keystroke a silent no-op.
            result_status = page.locator(".message-target-panel").get_by_role("status")
            expect(result_status).to_have_text("1 matching license", timeout=15000)
            expect(page.get_by_role("button", name="Operator Alpha", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Operator Beta", exact=False)).to_have_count(0)
            search.press("Enter")
            composer = page.get_by_role("textbox", name="New message", exact=True)
            expect(composer).to_be_visible()
            composer.fill("Keep this unsent draft")
            page.get_by_role("button", name="Close conversation").click()
            search.fill("")
            page.get_by_role("button", name="Operator Beta", exact=False).click()
            expect(composer).to_have_value("")
            page.get_by_role("button", name="Close conversation").click()
            page.get_by_role("button", name="Operator Alpha", exact=False).click()
            expect(composer).to_have_value("Keep this unsent draft")
            check(f"{width}: drafts survive immediate switching and stay per-license")
            page.get_by_role("combobox", name="Insert message template").select_option("starter-follow-up")
            expect(page.get_by_role("button", name="Replace draft", exact=True)).to_be_visible()
            expect(composer).to_have_value("Keep this unsent draft")
            page.get_by_role("button", name="Keep writing", exact=True).click()
            check(f"{width}: templates cannot silently overwrite a draft")
            composer.press("Control+Enter")
            expect(page.get_by_text("Sending is not enabled in this deployment.", exact=False)).to_be_visible()
            check(f"{width}: keyboard shortcut reviews but does not send")
            page.get_by_role("button", name="Back to editing", exact=True).click()
            page.screenshot(path=str(OUT / f"conversation-{width}-dark.png"), full_page=True)
            page.evaluate("window.__product.failure='MESSAGING_NO_ACTIVE_LEASE'")
            page.get_by_role("button", name="Refresh license messages").click()
            expect(page.get_by_text("This license no longer has an active lease.", exact=False)).to_be_visible()
            page.get_by_text("Diagnostic details", exact=True).click()
            expect(page.get_by_text("MESSAGING_NO_ACTIVE_LEASE", exact=True)).to_be_visible()
            page.screenshot(path=str(OUT / f"messaging-error-{width}-dark.png"), full_page=True)
            page.evaluate("window.__product.failure=null")
            page.get_by_role("button", name="Try again", exact=True).click()
            expect(composer).to_have_value("Keep this unsent draft")
            check(f"{width}: actionable messaging failure retries without losing the draft")
            page.get_by_role("button", name="Close conversation").click()
            search.fill("no-such-license")
            expect(page.get_by_text("No leased licenses match", exact=False)).to_be_visible()
            search.press("Escape")
            expect(search).to_have_value("")
            check(f"{width}: search empty state and Escape recovery")
            page.evaluate("window.__product.searchError=true")
            search.fill("Alpha")
            expect(page.get_by_role("button", name="Retry search")).to_be_visible()
            page.evaluate("window.__product.searchError=false")
            page.get_by_role("button", name="Retry search").click()
            expect(page.get_by_role("button", name="Operator Alpha", exact=False)).to_be_visible()
            check(f"{width}: failed search can retry in place")
            # Inspect every non-GET, not just POST: a PUT/PATCH/DELETE would
            # otherwise pass this guard silently.
            writes = page.evaluate("window.__product.calls.filter(call=>call.method && call.method!=='GET').map(call=>call.method+' '+call.path)")
            check(f"{width}: no sends or other writes", all(entry == "POST /api/licenses/messaging/send/preview" for entry in writes))
            context.close()
        check("No uncaught JavaScript errors", not report["errors"])
        browser.close()
finally:
    (OUT / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps({"mode":report["mode"],"routes":len(report["routes"]),"checks":len(report["checks"]),"errors":report["errors"]}, indent=2))
