"""Fixture-only product regression pass. Never signs in or sends to Unetwork.

Run against a local Vite server and BFF_MODE=fixture BFF_DEMO_SESSION=1 BFF.
CI uses a normal browser origin. An optional offline harness is only for the
restricted review environment; the report always names which mode was used.
"""
import importlib.util
import json
import os
import re
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

BASE = os.getenv("NODEHUB_TEST_URL", "http://127.0.0.1:5173")
if urlparse(BASE).hostname not in ("127.0.0.1", "localhost"):
    raise RuntimeError("This fixture test refuses non-loopback origins")
OUT = Path(os.getenv("NODEHUB_TEST_OUT", "artifacts/product-browser"))
OUT.mkdir(parents=True, exist_ok=True)
ROUTES = ["overview", "nodes", "rewards", "trends", "insights", "tasks", "license-pass", "messages", "bridge", "licenses", "security", "settings"]
DETAIL_ROUTES = [("insights?view=network", "insights")]
ALIASES = [("network-incentives", "insights?view=network"), ("dispenser", "license-pass")]
HARNESS = os.getenv("NODEHUB_OFFLINE_HARNESS")
SCENARIO = r"""(() => {
  const original = window.fetch;
  window.__product = { calls: [], scenario: false, failure: null, searchError: false, completeScan: false, accountOk: false, archived: false, escalation: false };
  const licenses = [
    { id: 'fixture-license-1', alias: 'Operator Alpha', isLeased: true, isBound: true },
    { id: 'fixture-license-2', alias: 'Operator Beta', isLeased: true, isBound: true }
  ];
  // The complete inventory adds a fresh, unleased, unassigned license so the
  // distribution flow can carry a mixed handoff: one pass-ready row and one the
  // provider already reports as assigned.
  const inventoryLicenses = licenses.concat([{ id: 'fixture-license-3', alias: 'Operator Gamma', isLeased: false, isBound: false }]);
  const envelope = (route, data, sources=[]) => Response.json({version:1,route,state:'ok',data,sources});
  window.fetch = async (path, options={}) => {
    const url = new URL(String(path), 'http://localhost');
    const state = window.__product;
    state.calls.push({path:url.pathname, method:options.method || 'GET'});
    if (!state.scenario) return original(path, options);
    if (url.pathname === '/api/account/status') {
      if (!state.accountOk) return Response.json({error:{code:'PROVIDER_TIMEOUT'},requestId:'fixture-summary'}, {status:502});
      return envelope(url.pathname, {source:'synthetic-fixture',kyc:{status:'verified',verifiedAt:new Date().toISOString()},wallet:{licenseLeaseDefaultSharePercentage:45,licenseLeaseDefaultDurationMonths:12,licenseLeaseDefaultMinUptimePercentage:60,licenseMarketplaceOn:false},messaging:{unreadCount:1,conversationCount:1}});
    }
    if (url.pathname === '/api/licenses/inventory') {
      const indexedAt = new Date().toISOString();
      const rows = inventoryLicenses;
      return envelope(url.pathname, {
        source: 'synthetic-fixture',
        licenses: rows,
        summary: { totalLicensesCount: rows.length, activeLicensesCount: 1, leasedLicensesCount: 2, boundLicensesCount: 1, recentlyValidLicensesCount: 1 },
        groups: [],
        activationCredits: null,
        providerTotal: rows.length,
        indexedAt,
        coverage: { state: 'complete', strategy: 'provider-pages', indexedCount: rows.length, providerTotal: rows.length, indexedAt },
        counts: { all: rows.length, reporting: 1, leased: 2, bound: 1, flagged: 0, transit: 0 },
        fetchedAt: indexedAt
      });
    }
    if (url.pathname === '/api/licenses') return envelope(url.pathname, {source:'synthetic-fixture',summary:null,groups:[],licenses,pagination:{page:1,pageSize:20,returnedCount:2,totalCount:2,nextPage:null,unavailable:false}});
    if (url.pathname === '/api/licenses/search') {
      if (state.searchError) return Response.json({error:{code:'PROVIDER_TIMEOUT'},requestId:'fixture-search'}, {status:502});
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const rows = licenses.filter(row => (row.alias + row.id).toLowerCase().includes(q));
      return envelope(url.pathname, {source:'synthetic-fixture',query:q,licenses:rows,pagination:{page:1,pageSize:20,returnedCount:rows.length,totalCount:rows.length,nextPage:null,unavailable:false},counts:{all:rows.length,leased:null,bound:null,reporting:null,flagged:null,transit:null},coverage:{state:'complete',strategy:'provider-query',indexedCount:null,providerTotal:rows.length,indexedAt:new Date().toISOString()},fetchedAt:new Date().toISOString()});
    }
    if (url.pathname === '/api/statistics/fleet-performance') {
      if (!state.completeScan) return Response.json({error:{code:'PROVIDER_TIMEOUT'},requestId:'fixture-fleet-scan'}, {status:502});
      const fetchedAt = new Date().toISOString();
      return envelope(url.pathname, {source:'upstream',totalLicenses:2,coverage:'complete',startedAt:fetchedAt,fetchedAt,rows:[
        {licenseId:'fixture-license-1',nodeId:'fixture-node-1',alias:'Operator Alpha',uptime7d:0.98,ups24hMicros:1200000,ups7dMicros:7200000,ups30dMicros:30000000,upsAllMicros:90000000,leased:true,bound:true,flagged:false},
        {licenseId:'fixture-license-2',nodeId:'fixture-node-2',alias:'Operator Beta',uptime7d:0,ups24hMicros:0,ups7dMicros:0,ups30dMicros:0,upsAllMicros:0,leased:true,bound:false,flagged:true}
      ]});
    }
    if (url.pathname === '/api/licenses/messaging') {
      if (state.failure) return Response.json({error:{code:state.failure},requestId:'fixture-messaging'}, {status:502});
      const id = url.searchParams.get('licenseId');
      // The prior-thread retention check depends on this exact body surviving a
      // failed refresh, so the conversation row stays stable across states.
      const inbound = state.escalation
        ? {id:'message-1',body:'My uptime has been good all month but my rewards are missing — can you check?',sentAt:'2026-09-15T12:00:00Z',readAt:null,isMine:false,readState:'unread'}
        : {id:'message-1',body:'Hello, could you help with my rewards?',sentAt:'2026-09-15T12:00:00Z',readAt:null,isMine:false,readState:'unread'};
      return envelope(url.pathname, {source:'synthetic-fixture',licenseId:id,alias:licenses.find(row=>row.id===id)?.alias,lease:{startAt:'2026-01-01T00:00:00Z',endAt:'2028-01-01T00:00:00Z'},eligibility:{isEligible:true,reason:'OK',myOptedIn:true,theirOptedIn:true},conversation:{createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-09-15T12:00:00Z',isArchived:state.archived,myOptIn:true,theirOptIn:true,hasMore:false,unreadCount:1,messages:[inbound]},fetchedAt:new Date().toISOString()});
    }
    if (url.pathname === '/api/licenses/messaging/assist/draft') {
      const id = url.searchParams.get('licenseId');
      const alias = licenses.find(row=>row.id===id)?.alias ?? null;
      const shared = {source:'synthetic-fixture',engine:'nodehub-policy-v1',licenseId:id,alias,evidence:[{label:'License',value:id,source:'fixture-lease'},{label:'Uptime (7d)',value:'98%',source:'fixture-performance'}],limitations:['Only the latest returned ULO message and up to 8 recent messages were considered.','Reward amounts, provider timelines, and account changes are never inferred from a message.'],latestMessageAt:'2026-09-15T12:00:00Z',context:{returnedMessageCount:1,consideredMessageCount:1,latestFrom:'ulo'},fetchedAt:new Date().toISOString()};
      if (state.escalation) {
        return envelope(url.pathname, {...shared,state:'escalation',intent:'escalation',risk:'review',confidence:'none',summary:'This looks like an account-specific problem that Unetwork official support has to investigate.',draft:null,reasonCode:'ESCALATE_MISSING_REWARDS',escalation:{recommended:true,destination:'support@unetwork.io',reasonCode:'ESCALATE_MISSING_REWARDS',verifiedFacts:[{label:'License',value:id},{label:'Uptime (7d)',value:'98%'}],requestedFacts:['license_id','account_email','issue_start','steps_attempted','screenshot_or_transaction_reference']}});
      }
      return envelope(url.pathname, {...shared,state:'ready',intent:'rewards',risk:'assist',confidence:'high',summary:'Prepared a conservative rewards reply from the latest ULO message and verified lease context.',draft:'Thanks for flagging this. Rewards can vary with uptime, task availability, location, carrier, device eligibility, successful completion, client demand, review, and network adjustments, so I can check the lease and next steps with you here.',reasonCode:'REWARDS_ACK',});
    }
    if (url.pathname === '/api/licenses/messaging/broadcast/audience') {
      const requested = url.searchParams.get('audience');
      const audience = {id:requested,boundLeasedLicenses:2,checkedLicenses:2,eligibleLicenses:1,eligibleUlos:1,eligibleUloCountComplete:true,excludedLicenses:1,unresolvedLicenses:0,truncated:false,maxRecipients:100};
      return envelope(url.pathname, {source:'synthetic-fixture',optedIn:true,audience,recipients:[{licenseId:'fixture-license-1',alias:'Operator Alpha'}],excluded:[{licenseId:'fixture-license-2',alias:'Operator Beta',reason:'THEIR_OPT_IN_REQUIRED'}],coverage:{state:'complete',checkedLicenses:2,truncated:false,maxRecipients:100},counts:{totalLicenses:2,eligible:1,excluded:1},exclusions:[{reason:'THEIR_OPT_IN_REQUIRED',count:1}],sample:[{licenseId:'fixture-license-1',alias:'Operator Alpha'}],fetchedAt:new Date().toISOString()});
    }
    if (url.pathname === '/api/licenses/messaging/broadcast/preview') {
      const body = JSON.parse(options.body);
      const audience = {id:body.audience,boundLeasedLicenses:2,checkedLicenses:2,eligibleLicenses:1,eligibleUlos:1,eligibleUloCountComplete:true,excludedLicenses:1,unresolvedLicenses:0,truncated:false,maxRecipients:100};
      return Response.json({version:1,ok:true,state:'preview',audience,recipients:[{licenseId:'fixture-license-1',alias:'Operator Alpha'}],recipientCount:1,coverage:{state:'complete',checkedLicenses:2,truncated:false,maxRecipients:100},counts:{totalLicenses:2,eligible:1,excluded:1},exclusions:[{reason:'THEIR_OPT_IN_REQUIRED',count:1}],confirmationId:'b'.repeat(43),messageLength:body.body.length,expiresAt:new Date(Date.now()+120000).toISOString(),confirmationRequired:true,readbackRequired:true,liveAccepted:false});
    }
    if (url.pathname === '/api/licenses/messaging/broadcast/confirm') {
      // Fail-closed stand-in for a provider mass send: the fixture never
      // reports a verified delivery, so the panel must stay in the
      // "not confirmed, do not retry automatically" state.
      return Response.json({version:1,ok:true,state:'unconfirmed',recipientCount:1});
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
        # The public entry intentionally opens on the landing page. Follow the
        # same user-visible path as an operator: start the synthetic session
        # through the landing-page demo button before asserting workspace state.
        demo_button = page.get_by_role("button", name="Explore the demo").first
        if demo_button.is_visible():
            demo_button.click()
    expect(page.get_by_role("button", name="Exit demo session")).to_be_visible(timeout=10000)

def navigate(page, route, expected=None):
    page.evaluate("route => { location.hash = '#/' + route }", route)
    expect(page.locator("main h1")).to_have_text(expected or route.replace("-", " "), ignore_case=True)
    page.wait_for_timeout(350)


REWARD_LABELS = (("AVAILABLE REWARDS", "available"), ("PENDING REWARDS", "pending"), ("LIFETIME RECORDED REWARDS", "recorded"))


def reward_values(text):
    """Pull the three reward balances out of a page the way an operator reads them."""
    found = {}
    for label, key in REWARD_LABELS:
        at = text.find(label)
        match = re.search(r"\$[\d,]+\.\d\d", text[at:at + 240]) if at >= 0 else None
        found[key] = match.group(0) if match else None
    return found


def widget_ids(page):
    return page.locator(".dashboard-widget").evaluate_all("els => els.map(el => el.dataset.widgetId)")


def dashboard_checks(page, width, theme):
    """Drive the configurable Overview: defaults, Add Metrics, editing, dashboards."""
    tag = f"overview-builder/{width}/{theme}"
    navigate(page, "overview")
    expect(page.get_by_role("heading", name="Overview", exact=True)).to_be_visible()

    # The three reward balances lead the dashboard and read exactly as the
    # Rewards page renders them. Parity is the requirement, so the values are
    # compared across the two surfaces instead of being pinned to fixture data.
    labels = page.locator(".dashboard-widget").evaluate_all("els => els.map(el => el.getAttribute('aria-label'))")
    check(f"{tag}: rewards lead the default layout", labels[:3] == ["Available rewards widget", "Pending rewards widget", "Lifetime recorded rewards widget"])
    overview_values = reward_values(page.locator("main").inner_text())
    check(f"{tag}: default rewards render values", all(overview_values.values()))
    navigate(page, "rewards")
    rewards_values = reward_values(page.locator("main").inner_text())
    check(f"{tag}: reward parity with Rewards", overview_values == rewards_values)
    navigate(page, "overview")

    # Add Metrics: search the library, pick a metric, confirm the preview, and
    # commit. Cancel has to leave the dashboard untouched.
    before = widget_ids(page)
    page.get_by_role("button", name="Add Metrics").click()
    dialog = page.get_by_role("dialog", name="Add Metrics")
    expect(dialog).to_be_visible()
    check(f"{tag}: metric categories are offered", dialog.locator(".dashboard-categories button").count() == 4)
    dialog.get_by_placeholder("Search metrics").fill("uptime")
    expect(dialog.locator(".dashboard-library-option").first).to_be_visible()
    check(f"{tag}: metric search filters the library", "uptime" in dialog.locator(".dashboard-library-option strong").first.inner_text().lower())
    dialog.get_by_role("button", name="Cancel").click()
    expect(dialog).not_to_be_visible()
    check(f"{tag}: cancelling the metric dialog adds nothing", widget_ids(page) == before)

    page.get_by_role("button", name="Add Metrics").click()
    dialog = page.get_by_role("dialog", name="Add Metrics")
    expect(dialog).to_be_visible()
    dialog.get_by_placeholder("Search metrics").fill("uptime")
    # Name the metric instead of taking whatever sorts first: a repeat title
    # would make the grid's per-widget controls ambiguous, which is a test
    # defect that hides the real one.
    dialog.locator(".dashboard-library-option").filter(has_text="Average 7D uptime").click()
    expect(dialog.locator(".dashboard-preview .ui-panel")).to_have_count(1)
    check(f"{tag}: choosing a metric renders a live preview")
    dialog.get_by_role("button", name="Add metric", exact=True).click()
    expect(dialog).not_to_be_visible()
    added = widget_ids(page)
    check(f"{tag}: adding a metric appends one widget", len(added) == len(before) + 1 and set(before) < set(added))
    expect(page.locator(f"[data-widget-id='{added[-1]}']")).to_have_attribute("aria-label", "Average 7D uptime widget")
    check(f"{tag}: no overflow after adding a widget", page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))

    # Edit mode: pointer handles for reordering, keyboard controls for moving
    # and sizing, configure/duplicate/remove, and Undo.
    page.get_by_role("button", name="Edit dashboard").click()
    expect(page.locator(".dashboard-widget-tools")).to_have_count(len(added))
    check(f"{tag}: edit mode exposes a drag handle per widget", page.locator(".dashboard-drag-handle").count() == len(added))
    page.get_by_role("button", name="Move Available rewards later").click()
    expect(page.locator(".dashboard-widget").first).to_have_attribute("data-widget-id", before[1])
    check(f"{tag}: keyboard move reorders the grid", widget_ids(page)[:2] == [before[1], before[0]])
    size = page.get_by_label("Available rewards size")
    size.select_option("wide")
    expect(page.locator(f"[data-widget-id='{before[0]}']")).to_have_attribute("data-size", "wide")
    check(f"{tag}: size menu resizes a widget")
    page.get_by_role("button", name="Configure Available rewards").click()
    configure = page.get_by_role("dialog", name="Configure metric")
    expect(configure).to_be_visible()
    configure.get_by_role("button", name="Apply changes").click()
    expect(configure).not_to_be_visible()
    check(f"{tag}: configure applies without changing the widget count", len(widget_ids(page)) == len(added))
    page.get_by_role("button", name="Remove Available rewards").click()
    expect(page.locator(".dashboard-widget")).to_have_count(len(added) - 1)
    check(f"{tag}: remove drops the widget")
    page.get_by_role("button", name="Undo").click()
    expect(page.locator(".dashboard-widget")).to_have_count(len(added))
    check(f"{tag}: undo restores the removed widget")
    page.get_by_role("button", name="Done").click()
    expect(page.locator(".dashboard-widget-tools")).to_have_count(0)
    check(f"{tag}: Done leaves edit mode")

    # Named dashboards: create an empty one, rename it, make it the default,
    # then delete it. The demo keeps layouts in the browser, never on a tenant.
    selector = page.locator(".dashboard-toolbar select").first
    page.locator(".dashboard-manage summary").click()
    page.get_by_role("button", name="New dashboard").click()
    create = page.get_by_role("dialog", name="New dashboard")
    create.get_by_label("Dashboard name").fill("Fleet watch")
    create.get_by_role("button", name="Create dashboard").click()
    expect(create).not_to_be_visible()
    check(f"{tag}: a named dashboard can be created", selector.locator("option").count() == 2)
    expect(page.get_by_text("Make this dashboard yours")).to_be_visible()
    check(f"{tag}: an empty dashboard offers Add Metrics and starter templates")
    page.get_by_role("button", name="Rewards", exact=True).click()
    expect(page.locator(".dashboard-widget")).to_have_count(7)
    check(f"{tag}: a starter template fills an empty dashboard")
    page.locator(".dashboard-manage summary").click()
    page.get_by_role("button", name="Rename dashboard").click()
    rename = page.get_by_role("dialog", name="Rename dashboard")
    rename.get_by_label("Dashboard name").fill("Fleet watch daily")
    rename.get_by_role("button", name="Rename", exact=True).click()
    expect(rename).not_to_be_visible()
    check(f"{tag}: a dashboard can be renamed", "Fleet watch daily" in selector.locator("option:checked").inner_text())
    page.locator(".dashboard-manage summary").click()
    page.get_by_role("button", name="Set as default").click()
    expect(page.locator(".dashboard-toolbar")).to_contain_text("Saved in this browser")
    check(f"{tag}: demo layouts stay browser-local", "Default" in selector.locator("option:checked").inner_text())
    page.locator(".dashboard-manage summary").click()
    page.get_by_role("button", name="Delete dashboard").click()
    delete = page.get_by_role("dialog", name="Delete dashboard")
    delete.get_by_role("button", name="Delete dashboard", exact=True).click()
    expect(delete).not_to_be_visible()
    check(f"{tag}: a dashboard can be deleted", selector.locator("option").count() == 1)
    check(f"{tag}: no overflow after dashboard edits", page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
    page.screenshot(path=str(OUT / f"overview-builder-{width}-{theme}.png"))

    # The metric dialog is the one modal flow an operator meets on a phone, so
    # it has to open, stay inside the viewport, and close with Escape.
    if width < 1024:
        page.get_by_role("button", name="Add Metrics").click()
        dialog = page.get_by_role("dialog", name="Add Metrics")
        expect(dialog).to_be_visible()
        check(f"{tag}: the metric dialog stays inside the viewport", page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()
        check(f"{tag}: Escape closes the metric dialog")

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
                    page.screenshot(path=str(OUT / f"{route}-{width}-{theme}.png"))
                for route, expected in DETAIL_ROUTES:
                    navigate(page, route, expected)
                    check(f"{route}/{width}/{theme}: one page heading", page.locator("main h1").count() == 1)
                    check(f"{route}/{width}/{theme}: network detail is explicit", page.get_by_role("heading", name="Network incentive detail", exact=True).count() == 1)
                    check(f"{route}/{width}/{theme}: hourly and withdrawal detail remain", page.get_by_role("heading", name="Hourly incentives", exact=True).count() == 1 and page.get_by_role("heading", name="Withdrawal summary", exact=True).count() == 1)
                    check(f"{route}/{width}/{theme}: duplicate network summary blocks removed", page.get_by_role("heading", name="Incentive actions", exact=True).count() == 0 and page.get_by_role("heading", name="Earning licenses", exact=True).count() == 0)
                    check(f"{route}/{width}/{theme}: no page overflow", page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
                    report["routes"].append({"route":route,"width":width,"theme":theme,"height":page.locator("main").evaluate("el=>el.scrollHeight")})
                    page.screenshot(path=str(OUT / f"insights-network-{width}-{theme}.png"))
                for alias, canonical in ALIASES:
                    page.goto(f"{BASE}/#/{alias}", wait_until="domcontentloaded")
                    page.wait_for_timeout(350)
                    check(f"{alias}/{width}/{theme}: redirects to {canonical}", page.url.endswith(f"#/{canonical}"))
                page.goto(f"{BASE}/#/network-incentives?unexpected=1", wait_until="domcontentloaded")
                page.wait_for_timeout(350)
                check(f"network-incentives/{width}/{theme}: invalid query stays on safe Overview", page.get_by_role("heading", name="Overview", exact=True).count() == 1)
                if width < 1024:
                    page.get_by_role("button", name="Open navigation").click()
                    expect(page.get_by_role("dialog", name="Navigation")).to_be_visible()
                    page.keyboard.press("Escape")
                    expect(page.get_by_role("dialog", name="Navigation")).not_to_be_visible()
                    check(f"{width}/{theme}: mobile navigation opens and Escape closes")
                dashboard_checks(page, width, theme)
                context.close()
        for theme, width in ((theme, width) for theme in ("dark", "light") for width in (375, 768, 1280, 1440)):
            context = browser.new_context(viewport={"width":width,"height":1000}, color_scheme=theme, reduced_motion="reduce")
            page = context.new_page()
            page.on("pageerror", lambda error: report["errors"].append(str(error)))
            boot(page, theme, scenario=True)
            navigate(page, "messages")
            # Messages opens as a support inbox: no operator is selected, the
            # account search leads, and the provider's page is a fallback.
            expect(page.get_by_role("heading", name="Messages", exact=True).first).to_be_visible()
            search = page.get_by_role("searchbox", name="Search all conversations")
            expect(search).to_be_visible()
            expect(page.get_by_text("Scan is manual and requires an active NodeHub session", exact=False)).to_be_visible()
            check(f"{width}/{theme}: Messages opens as a support inbox with search leading")
            # A failed account read must surface as a failure, not as a silently
            # successful empty summary.
            expect(page.get_by_text("Account summary is unavailable; the conversation workspace can still be used", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Retry summary")).to_be_visible()
            check(f"{width}/{theme}: account summary failure does not block messaging and offers a retry")
            # The browser fallback stays collapsed until asked for, and it is
            # reachable and closable with the keyboard alone.
            browse = page.locator("details.message-browse-disclosure")
            expect(browse).to_have_count(1)
            expect(browse).not_to_have_attribute("open", "")
            browse.locator("summary").focus()
            page.keyboard.press("Enter")
            expect(browse).to_have_attribute("open", "")
            expect(browse.get_by_role("button", name="Operator Alpha", exact=False)).to_be_visible()
            page.keyboard.press("Enter")
            expect(browse).not_to_have_attribute("open", "")
            check(f"{width}/{theme}: browse leased operators is a collapsed keyboard fallback")
            search.fill("Alpha")
            # Enter only selects when the directory search has settled on exactly one
            # result, so wait for the settled status before pressing it. Asserting on
            # the result list here would pass trivially while the read is still in
            # flight and make the Enter keystroke a silent no-op.
            results = page.locator("#message-target-results")
            result_status = results.locator("p").first
            expect(result_status).to_have_text("1 matching operators", timeout=15000)
            expect(results.get_by_role("button", name="Operator Alpha", exact=False)).to_be_visible()
            expect(results.get_by_role("button", name="Operator Beta", exact=False)).to_have_count(0)
            results.get_by_role("button", name="Operator Alpha", exact=False).click()
            composer = page.get_by_role("textbox", name="Reply to Operator Alpha", exact=True)
            expect(composer).to_be_visible()
            # Opening a conversation moves focus to its heading; closing returns
            # focus to the search control the operator came from.
            expect(page.locator(".message-conversation-header h3")).to_be_focused()
            check(f"{width}/{theme}: unique search result opens the conversation and focuses its heading")
            composer.fill("Keep this unsent draft")
            page.get_by_role("button", name="Close conversation").click()
            expect(page.locator("input[name='message-search']")).to_be_focused()
            check(f"{width}/{theme}: closing the conversation returns focus to search")
            search.fill("Beta")
            expect(result_status).to_have_text("1 matching operators", timeout=15000)
            results.get_by_role("button", name="Operator Beta", exact=False).click()
            composer = page.get_by_role("textbox", name="Reply to Operator Beta", exact=True)
            expect(composer).to_have_value("")
            page.get_by_role("button", name="Close conversation").click()
            search.fill("Alpha")
            expect(result_status).to_have_text("1 matching operators", timeout=15000)
            results.get_by_role("button", name="Operator Alpha", exact=False).click()
            composer = page.get_by_role("textbox", name="Reply to Operator Alpha", exact=True)
            expect(composer).to_have_value("Keep this unsent draft")
            check(f"{width}/{theme}: drafts survive immediate switching and stay per-license")
            page.locator("details.message-template-disclosure summary").click()
            page.get_by_role("combobox", name="Insert message template").select_option("starter-follow-up")
            expect(page.get_by_role("button", name="Replace draft", exact=True)).to_be_visible()
            expect(composer).to_have_value("Keep this unsent draft")
            page.get_by_role("button", name="Keep writing", exact=True).click()
            check(f"{width}/{theme}: templates cannot silently overwrite a draft")
            composer.press("Control+Enter")
            expect(page.get_by_text("Sending is not enabled in this deployment.", exact=False)).to_be_visible()
            check(f"{width}/{theme}: keyboard shortcut reviews but does not send")
            page.get_by_role("button", name="Back to editing", exact=True).click()
            page.screenshot(path=str(OUT / f"conversation-{width}-{theme}.png"))
            # A failed revalidation keeps the last verified thread on screen and
            # announces the failure instead of replacing the conversation.
            page.evaluate("window.__product.failure='MESSAGING_NO_ACTIVE_LEASE'")
            page.locator("details.message-optional-details").first.locator("summary").click()
            page.get_by_role("button", name="Refresh conversation").first.click()
            refresh_alert = page.locator(".state-callout-refresh")
            expect(refresh_alert).to_contain_text("The latest data could not be refreshed", timeout=15000)
            expect(page.get_by_text("Hello, could you help with my rewards?", exact=False)).to_be_visible()
            page.screenshot(path=str(OUT / f"messaging-error-{width}-{theme}.png"))
            check(f"{width}/{theme}: failed conversation refresh keeps the prior thread visible")
            page.evaluate("window.__product.failure=null")
            page.get_by_role("button", name="Refresh conversation").first.click()
            expect(refresh_alert).to_have_count(0)
            expect(composer).to_have_value("Keep this unsent draft")
            check(f"{width}/{theme}: conversation refresh recovers without losing the draft")
            # Escalation is a review state that points the operator at official
            # Unetwork support and never claims anything was sent.
            page.evaluate("window.__product.escalation=true")
            page.get_by_role("button", name="Refresh conversation").first.click()
            expect(page.get_by_text("rewards are missing", exact=False)).to_be_visible(timeout=15000)
            page.get_by_role("button", name="Suggest reply").click()
            expect(page.get_by_text("Decision details", exact=True).first).to_be_visible(timeout=15000)
            page.get_by_text("Decision details", exact=True).first.click()
            escalation = page.locator(".message-assist-escalation")
            expect(escalation.get_by_role("heading", name="Escalation recommended")).to_be_visible(timeout=15000)
            expect(escalation.get_by_text("support@unetwork.io", exact=False).first).to_be_visible()
            expect(escalation.get_by_text("NodeHub has not contacted Unetwork", exact=False)).to_be_visible()
            page.get_by_role("button", name="Draft the escalation note").click()
            escalation_draft = composer.input_value()
            check(f"{width}/{theme}: escalation draft addresses official support", "support@unetwork.io" in escalation_draft and "Nothing has been sent to Unetwork yet" in escalation_draft)
            expect(escalation.get_by_role("button", name="Draft the escalation note")).to_be_visible()
            expect(page.get_by_text("Escalation sent", exact=False)).to_have_count(0)
            check(f"{width}/{theme}: escalation never claims a message was sent")
            # An archived thread stays readable and is labelled as archived.
            page.evaluate("window.__product.escalation=false")
            page.evaluate("window.__product.archived=true")
            page.get_by_role("button", name="Refresh conversation").first.click()
            expect(page.get_by_text("Unetwork reports this conversation as archived", exact=False)).to_be_visible(timeout=15000)
            expect(page.get_by_text("Hello, could you help with my rewards?", exact=False)).to_be_visible()
            check(f"{width}/{theme}: archived conversation is labelled and stays readable")
            page.evaluate("window.__product.archived=false")
            page.get_by_role("button", name="Close conversation").click()
            search.fill("no-such-license")
            expect(page.get_by_text("No matching operators", exact=False)).to_be_visible()
            search.press("Escape")
            expect(search).to_have_value("")
            check(f"{width}/{theme}: search empty state and Escape recovery")
            page.evaluate("window.__product.searchError=true")
            search.fill("Alpha")
            expect(page.get_by_role("button", name="Retry search")).to_be_visible()
            page.evaluate("window.__product.searchError=false")
            page.get_by_role("button", name="Retry search").click()
            expect(results.get_by_role("button", name="Operator Alpha", exact=False)).to_be_visible()
            check(f"{width}/{theme}: failed search can retry in place")
            navigate(page, "nodes")
            expect(page.get_by_role("heading", name="Fleet table")).to_be_visible()
            expect(page.get_by_text("Current page", exact=False).first).to_be_visible()
            nodes_search = page.get_by_role("searchbox", name="Search alias, license ID, node, or device")
            nodes_search.fill("Alpha")
            expect(page.get_by_text("Operator Alpha", exact=True)).to_be_visible(timeout=15000)
            nodes_search.press("Enter")
            expect(page.get_by_role("button", name="Back to fleet")).to_be_visible()
            page.get_by_role("button", name="Back to fleet").click()
            nodes_search = page.get_by_role("searchbox", name="Search alias, license ID, node, or device")
            nodes_search.press("Escape")
            expect(nodes_search).to_have_value("")
            expect(page.get_by_text("Current page", exact=False).first).to_be_visible()
            page.get_by_role("button", name="Analyze full fleet").click()
            scan_control = page.locator(".fleet-scan-control")
            expect(scan_control.get_by_role("alert")).to_contain_text("current returned page remains the fallback", timeout=15000)
            check(f"{width}/{theme}: Nodes retained returned rows after scan failure", page.locator(".nodes-license-name").count() > 0)
            page.evaluate("window.__product.completeScan=true")
            page.get_by_role("button", name="Analyze full fleet").click()
            expect(page.get_by_text("Full fleet · received", exact=False)).to_be_visible(timeout=15000)
            expect(page.get_by_text("Full fleet · 2 licenses", exact=False).first).to_be_visible()
            nodes_search = page.get_by_role("searchbox", name="Search alias, license ID, node, or device")
            nodes_search.fill("Alpha")
            expect(page.locator(".nodes-license-name", has_text="Operator Alpha").first).to_be_visible()
            expect(page.locator(".nodes-license-name", has_text="Operator Beta")).to_have_count(0)
            nodes_search.press("Escape")
            expect(nodes_search).to_have_value("")
            check(f"{width}/{theme}: Nodes search, unique Enter drilldown, Escape, failed fallback, and complete scan")
            # 200% zoom presents roughly half the CSS viewport. Resize to that
            # equivalent width so the inbox is exercised in the same stacked
            # layout without relying on a browser-specific zoom API.
            navigate(page, "messages")
            expect(page.get_by_role("heading", name="Messages", exact=True).first).to_be_visible()
            page.set_viewport_size({"width": max(384, width // 2), "height": 1000})
            page.wait_for_timeout(150)
            check(f"{width}/{theme}: Messages stays contained at 200% zoom", page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"))
            page.set_viewport_size({"width": width, "height": 1000})
            page.wait_for_timeout(150)
            # Broadcast is its own mode: the audience is resolved before a draft,
            # exclusions are inspectable, and the final step is a native dialog
            # that Escape closes without sending. The fixture answers every write,
            # so no real provider mutation can occur.
            page.get_by_role("button", name="New broadcast").click()
            expect(page.locator(".message-broadcast-panel")).to_be_visible()
            expect(page.get_by_role("heading", name="Broadcast to ULOs", exact=True)).to_be_visible()
            expect(page.locator(".message-broadcast-count-label")).to_have_text("selected recipient", timeout=15000)
            exclusions = page.locator("details.message-broadcast-exclusion-detail")
            expect(exclusions).to_have_count(1)
            expect(exclusions.locator("summary")).to_contain_text("Inspect exclusions")
            exclusions.locator("summary").focus()
            page.keyboard.press("Enter")
            expect(exclusions).to_have_attribute("open", "")
            # The same reason appears in the rollup and on the license row, so
            # scope each assertion to one of them.
            expect(exclusions.get_by_text("Operator Beta", exact=False).first).to_be_visible()
            expect(exclusions.get_by_text("Operator disabled messaging", exact=False).first).to_be_visible()
            expect(exclusions.get_by_text("not a judgement about the license", exact=False)).to_have_count(0)
            check(f"{width}/{theme}: broadcast exclusions are inspected by keyboard")
            page.get_by_label("Broadcast message").fill("Scheduled maintenance tonight at 22:00 UTC.")
            page.get_by_role("button", name="Review broadcast").click()
            expect(page.get_by_role("heading", name="Reviewed broadcast")).to_be_visible(timeout=15000)
            page.get_by_role("button", name="Continue to final confirmation").click()
            dialog = page.get_by_role("dialog", name="Confirm broadcast")
            expect(dialog).to_be_visible()
            expect(dialog.get_by_text("Every eligible ULO", exact=False).first).to_be_visible()
            expect(dialog.get_by_text("Scheduled maintenance tonight at 22:00 UTC.", exact=True)).to_be_visible()
            # The provider mass-send contract is still not accepted, so the
            # dialog must fail closed instead of offering a live send.
            expect(dialog.get_by_text("Delivery is disabled", exact=False)).to_be_visible()
            expect(dialog.get_by_role("button", name="Delivery unavailable")).to_be_disabled()
            check(f"{width}/{theme}: broadcast confirmation fails closed without a provider contract", page.evaluate("document.activeElement && document.activeElement.closest('dialog') !== null"))
            dialog.press("Escape")
            expect(dialog).not_to_be_visible()
            expect(page.get_by_label("Broadcast message")).to_have_value("Scheduled maintenance tonight at 22:00 UTC.")
            check(f"{width}/{theme}: broadcast confirmation dialog closes with Escape and keeps the draft")
            page.screenshot(path=str(OUT / f"broadcast-{width}-{theme}.png"))
            page.get_by_role("button", name="Close broadcast").click()
            expect(page.get_by_role("heading", name="Messages", exact=True).first).to_be_visible()
            check(f"{width}/{theme}: closing broadcast returns to the inbox")
            # Inspect every non-GET, not just POST: a PUT/PATCH/DELETE would
            # otherwise pass this guard silently. Only the fixture-answered
            # review steps may appear, and neither confirm path may ever fire.
            allowed_writes = {"POST /api/licenses/messaging/send/preview", "POST /api/licenses/messaging/broadcast/preview", "POST /api/licenses/messaging/broadcast/confirm"}
            writes = page.evaluate("window.__product.calls.filter(call=>call.method && call.method!=='GET').map(call=>call.method+' '+call.path)")
            check(f"{width}/{theme}: no sends or other writes", all(entry in allowed_writes for entry in writes))
            check(f"{width}/{theme}: no confirm or provider mutation", "POST /api/licenses/messaging/send/confirm" not in writes and "POST /api/licenses/messaging/broadcast/confirm" not in writes)
            context.close()
        # Licenses -> Prepare distribution -> License Pass at every shipped
        # breakpoint in both themes. The scenario fixture serves one complete
        # three-license snapshot, so the handoff can carry a mixed selection and
        # the pass surface is exercised against the same catalog Licenses read.
        for theme in ("dark", "light"):
            for width in (375, 768, 1280, 1440):
                context = browser.new_context(viewport={"width":width,"height":1000}, color_scheme=theme, reduced_motion="reduce")
                page = context.new_page()
                page.on("pageerror", lambda error: report["errors"].append(str(error)))
                boot(page, theme, scenario=True)
                # The messaging lane already proves a failed account read is
                # surfaced. Here the account read succeeds, so the provider's
                # lease defaults can be shown read-only beside the draft.
                page.evaluate("window.__product.accountOk = true")
                navigate(page, "licenses")
                page.get_by_role("checkbox", name="Select Operator Gamma").check()
                page.get_by_role("checkbox", name="Select Operator Alpha").check()
                check(f"distribution/{width}/{theme}: mixed selection accepted on Licenses")
                page.get_by_role("button", name="Add to pool").click()
                expect(page.locator("main h1")).to_have_text("license pass", ignore_case=True)
                expect(page.get_by_role("heading", name="Selected from Licenses")).to_be_visible()
                expect(page.get_by_text("1 of 2 eligible", exact=True)).to_be_visible()
                # The same reason sentence also renders on the inventory row, so
                # scope each verdict to the handoff list it belongs to.
                handoff_list = page.get_by_role("list", name="Selected licenses from Licenses")
                expect(handoff_list.get_by_text("Already assigned to another device.", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Remove Operator Alpha from this handoff")).to_be_visible()
                check(f"distribution/{width}/{theme}: ineligible handed-off license is named with its reason")
                expect(page.get_by_text("ULO share %", exact=True)).to_be_visible()
                expect(page.get_by_label("Dispenser name")).to_be_visible()
                expect(page.get_by_label("Visitor guidance")).to_be_visible()
                expect(page.get_by_label("Duration months")).to_be_visible()
                expect(page.get_by_label("Minimum uptime %")).to_be_visible()
                expect(page.get_by_label("Marketplace visible")).to_be_visible()
                expect(page.get_by_text("Pool membership and settings save durably", exact=False)).to_be_visible()
                expect(page.get_by_role("button", name="Save configuration")).to_be_visible()
                expect(page.get_by_role("button", name="Refresh activity")).to_be_visible()
                check(f"distribution/{width}/{theme}: provider terms and durable pool controls render with issuing gated")
                pool_search = page.get_by_role("searchbox", name="Search pool inventory")
                pool_search.fill("Gamma")
                expect(page.get_by_role("list", name="Dispenser pool inventory").get_by_text("Operator Gamma", exact=True)).to_be_visible()
                pool_search.fill("")
                check(f"distribution/{width}/{theme}: pool inventory search stays account-scoped")
                page.screenshot(path=str(OUT / f"distribution-{width}-{theme}.png"))
                page.get_by_role("button", name="Remove Operator Alpha from this handoff").click()
                expect(handoff_list.get_by_text("Already assigned to another device.", exact=True)).to_have_count(0)
                expect(page.get_by_text("1 of 1 eligible", exact=True)).to_be_visible()
                check(f"distribution/{width}/{theme}: ineligible handoff row is removable on its own")
                navigate(page, "licenses")
                expect(page.get_by_role("checkbox", name="Select Operator Gamma")).to_be_checked()
                expect(page.get_by_role("checkbox", name="Select Operator Alpha")).not_to_be_checked()
                check(f"distribution/{width}/{theme}: back navigation keeps the handed-off selection")
                if width in (375, 768, 1280, 1440):
                    # A browser zoom of 200% presents roughly half the CSS
                    # viewport. Resize to that equivalent width (respecting the
                    # app's 320px minimum canvas) so the fixture pass exercises
                    # the same stacked layout without relying on a browser-
                    # specific zoom API. The 384px floor leaves room for the
                    # shell's minimum readable content width.
                    page.set_viewport_size({"width": max(384, width // 2), "height": 1000})
                    page.wait_for_timeout(100)
                    check(f"distribution/{width}/{theme}: 200% zoom stays contained", page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"))
                    page.set_viewport_size({"width": width, "height": 1000})
                distribution_writes = page.evaluate("window.__product.calls.filter(call=>call.method && call.method!=='GET').map(call=>call.method+' '+call.path)")
                check(f"distribution/{width}/{theme}: no provider writes", distribution_writes == [])
                distribution_paths = page.evaluate("window.__product.calls.map(call=>call.path)")
                check(f"distribution/{width}/{theme}: one authoritative catalog", "/api/licenses/inventory" in distribution_paths and "/api/licenses" not in distribution_paths)
                context.close()
        check("No uncaught JavaScript errors", not report["errors"])
        browser.close()
finally:
    (OUT / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps({"mode":report["mode"],"routes":len(report["routes"]),"checks":len(report["checks"]),"errors":report["errors"]}, indent=2))
