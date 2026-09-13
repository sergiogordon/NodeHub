import { useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Download,
  FileKey2,
  Gift,
  LayoutDashboard,
  ListChecks,
  Menu,
  MessageSquare,
  Network,
  PackageOpen,
  Search,
  Settings2,
  ShieldCheck,
  Terminal,
  Ticket,
  TrendingUp,
  X,
} from "lucide-react";
import {
  WORKSPACES,
  account,
  balances,
  dailyRewards,
  dailyUptime,
  fleet,
  fleetRows,
  hourlyIncentive,
  insights,
  num,
  pct,
  usd,
  usd0,
} from "./sample-data";
import { AreaChart, BarChart, Gauge, Sparkline } from "./charts";

const navIcons: Record<string, typeof LayoutDashboard> = {
  Overview: LayoutDashboard,
  Nodes: Network,
  Rewards: Gift,
  Trends: TrendingUp,
  Insights: Activity,
  Tasks: ListChecks,
  Dispenser: PackageOpen,
  Messages: MessageSquare,
  "Network Incentives": Ticket,
  Bridge: ArrowLeftRight,
  Licenses: FileKey2,
  Security: ShieldCheck,
  Settings: Settings2,
};

function stageTone(stage: string) {
  if (stage === "Flagged") return "bad";
  if (stage === "Available") return undefined;
  return "good";
}

export function VariationSignal() {
  const [navOpen, setNavOpen] = useState(false);
  const closeNav = () => setNavOpen(false);

  return (
    <div className="dz-signal dz-root" data-nav-open={navOpen}>
      <div className="dz-nav-backdrop" onClick={closeNav} aria-hidden />
      <div className="dz-app">
        <aside className="dz-side">
          <div className="dz-brand">
            <span className="dz-brand-mark">
              <Terminal size={18} strokeWidth={2.4} />
            </span>
            <div>
              <p className="dz-brand-name">NODEHUB</p>
              <p className="dz-brand-sub">Signal / Ops</p>
            </div>
            <button
              type="button"
              className="dz-nav-close dz-panel"
              onClick={closeNav}
              aria-label="Close navigation"
              style={{ marginLeft: "auto", width: 34, height: 34, color: "var(--text)", cursor: "pointer" }}
            >
              <X size={16} />
            </button>
          </div>
          <p className="dz-nav-group">Workspace</p>
          <nav className="space-y-0.5">
            {WORKSPACES.map((item, i) => {
              const Icon = navIcons[item.name];
              return (
                <a key={item.name} className="dz-nav-link" data-active={i === 0} href="#/design/signal" onClick={closeNav}>
                  <Icon size={16} strokeWidth={2} />
                  {item.name}
                </a>
              );
            })}
          </nav>
          <div className="mt-auto pt-5">
            <div className="dz-panel" style={{ padding: "0.85rem 0.9rem" }}>
              <p className="dz-mono" style={{ fontSize: "0.66rem", letterSpacing: "0.1em", color: "var(--text-dim)", textTransform: "uppercase" }}>
                Session
              </p>
              <p className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "0.8rem", marginTop: "0.4rem" }}>
                {account.wallet}
              </p>
              <p className="dz-mono" style={{ color: "var(--accent)", fontSize: "0.7rem", marginTop: "0.25rem" }}>
                <span className="dz-dot" style={{ marginRight: "0.4rem" }} />
                {account.chain}
              </p>
            </div>
          </div>
        </aside>

        <div className="dz-main">
          <header className="dz-topbar">
            <button
              type="button"
              className="dz-only-sm dz-panel"
              onClick={() => setNavOpen(true)}
              aria-label="Open navigation"
              style={{ width: 44, height: 44, flexShrink: 0, color: "var(--text)", cursor: "pointer" }}
            >
              <Menu size={18} />
            </button>
            <div>
              <h1 className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "1.1rem", fontWeight: 600, margin: 0 }}>
                OVERVIEW
              </h1>
              <p style={{ fontSize: "0.78rem", color: "var(--text-dim)", margin: "0.15rem 0 0" }}>
                Fleet telemetry &amp; reward flow · live
              </p>
            </div>
            <div className="ml-auto dz-hide-sm">
              <div
                className="dz-panel dz-mono"
                style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.45rem 0.7rem", fontSize: "0.76rem", color: "var(--text-dim)" }}
              >
                <Search size={14} />
                search alias / license / node…
              </div>
            </div>
            <button
              className="dz-panel dz-mono"
              style={{ display: "flex", alignItems: "center", gap: "0.4rem", padding: "0.5rem 0.85rem", fontSize: "0.76rem", color: "var(--text)", cursor: "pointer" }}
            >
              <Download size={14} />
              export
            </button>
          </header>

          {/* ticker */}
          <div className="dz-panel dz-ticker" style={{ margin: "0 clamp(1.25rem,3vw,2.25rem)", padding: "0.55rem 1rem", borderRadius: 8 }}>
            <span>
              <span className="dz-dot" style={{ marginRight: "0.5rem" }} />
              FLEET {num(fleet.bound)} BOUND
            </span>
            <span>UPTIME {pct(fleet.avgUptime)}</span>
            <span style={{ color: "var(--accent)" }}>24H +{usd(balances.today)}</span>
            <span>7D {usd(balances.week)}</span>
            <span>LEASED {num(fleet.leased)}</span>
            <span style={{ color: "var(--amber)" }}>FLAGGED {fleet.flagged}</span>
            <span>PENDING {usd(balances.pending)}</span>
          </div>

          <div className="dz-content">
            {/* metric row */}
            <section className="dz-metric-grid" aria-label="Key metrics">
              {[
                { label: "Available rewards", value: usd(balances.available), series: dailyRewards, tone: "good" as const, delta: "+4.2%" },
                { label: "24h earnings", value: usd(balances.today), series: dailyRewards.slice(-10), tone: "good" as const, delta: "+8.1%" },
                { label: "Fleet uptime", value: pct(fleet.avgUptime), series: dailyUptime, tone: "good" as const, delta: "SLA 98.8%" },
                { label: "Flagged", value: String(fleet.flagged), series: [3, 4, 4, 5, 5, 6, 6], tone: "warn" as const, delta: "review" },
              ].map((m) => (
                <div key={m.label} className="dz-metric">
                  <div className="dz-scanline" />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start", position: "relative" }}>
                    <p className="dz-metric-label">{m.label}</p>
                    <span className="dz-chip" data-tone={m.tone}>
                      {m.delta}
                    </span>
                  </div>
                  <p className="dz-metric-value">{m.value}</p>
                  <div style={{ height: 34, marginTop: "0.6rem", color: m.tone === "warn" ? "var(--amber)" : "var(--accent)" }}>
                    <Sparkline data={m.series} className="w-full h-full" />
                  </div>
                </div>
              ))}
            </section>

            {/* main grid */}
            <div style={{ display: "grid", gap: "1rem", gridTemplateColumns: "minmax(0,2fr) minmax(0,1fr)", marginTop: "1rem" }} className="dz-grid-main">
              <div className="dz-panel" style={{ padding: "1.2rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <p className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "0.92rem", fontWeight: 600 }}>
                      REWARD_FLOW · 30D
                    </p>
                    <p style={{ color: "var(--text-dim)", fontSize: "0.76rem", marginTop: "0.2rem" }}>USD before withdrawal fees</p>
                  </div>
                  <span className="dz-chip" data-tone="good">
                    peak {usd0(Math.max(...dailyRewards))}
                  </span>
                </div>
                <div style={{ height: 210, marginTop: "1rem", color: "var(--accent)" }}>
                  <AreaChart data={dailyRewards} className="w-full h-full" strokeWidth={2} />
                </div>
              </div>

              <div className="dz-panel" style={{ padding: "1.2rem", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
                <p className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "0.92rem", fontWeight: 600, alignSelf: "flex-start" }}>
                  UPTIME
                </p>
                <div style={{ position: "relative", marginTop: "0.5rem", color: "var(--accent)" }}>
                  <Gauge value={fleet.avgUptime} size={150} stroke={10} trackClassName="dz-gauge-track" />
                  <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
                    <div style={{ textAlign: "center" }}>
                      <p className="dz-mono" style={{ fontSize: "1.5rem", fontWeight: 600, color: "var(--text-strong)" }}>
                        {pct(fleet.avgUptime)}
                      </p>
                      <p className="dz-mono" style={{ fontSize: "0.66rem", color: "var(--text-dim)", letterSpacing: "0.1em" }}>
                        30D AVG
                      </p>
                    </div>
                  </div>
                </div>
                <div className="dz-mono" style={{ display: "flex", gap: "1.25rem", marginTop: "0.5rem", fontSize: "0.72rem", color: "var(--text-dim)" }}>
                  <span>best {pct(fleet.bestUptime)}</span>
                  <span style={{ color: "var(--amber)" }}>worst {pct(fleet.worstUptime)}</span>
                </div>
              </div>
            </div>

            {/* incentive + insights */}
            <div style={{ display: "grid", gap: "1rem", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)", marginTop: "1rem" }} className="dz-grid-main">
              <div className="dz-panel" style={{ padding: "1.2rem" }}>
                <p className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "0.92rem", fontWeight: 600 }}>
                  INCENTIVE_BY_HOUR · UTC
                </p>
                <div style={{ height: 130, marginTop: "1rem", color: "var(--accent-dim)" }}>
                  <BarChart data={hourlyIncentive} className="w-full h-full" />
                </div>
                <p className="dz-mono" style={{ color: "var(--text-dim)", fontSize: "0.72rem", marginTop: "0.6rem" }}>
                  peak 17:00–19:00 · 92% fleet active
                </p>
              </div>
              <div className="dz-panel" style={{ padding: "1.2rem" }}>
                <p className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "0.92rem", fontWeight: 600 }}>
                  SIGNALS
                </p>
                <ul style={{ listStyle: "none", padding: 0, margin: "0.9rem 0 0", display: "flex", flexDirection: "column", gap: "0.7rem" }}>
                  {insights.map((s) => (
                    <li key={s.title} style={{ display: "flex", gap: "0.7rem" }}>
                      <span
                        className="dz-dot"
                        style={{
                          marginTop: "0.35rem",
                          background: s.tone === "watch" ? "var(--amber)" : s.tone === "good" ? "var(--accent)" : "var(--text-dim)",
                          boxShadow: `0 0 8px ${s.tone === "watch" ? "var(--amber)" : s.tone === "good" ? "var(--accent)" : "transparent"}`,
                        }}
                      />
                      <div>
                        <p className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "0.8rem" }}>
                          {s.title}
                        </p>
                        <p style={{ color: "var(--text-dim)", fontSize: "0.78rem", marginTop: "0.15rem" }}>{s.body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* fleet table */}
            <div className="dz-panel" style={{ padding: "1.2rem", marginTop: "1rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.4rem" }}>
                <div>
                  <p className="dz-mono" style={{ color: "var(--text-strong)", fontSize: "0.92rem", fontWeight: 600 }}>
                    FLEET_PERFORMANCE
                  </p>
                  <p style={{ color: "var(--text-dim)", fontSize: "0.76rem", marginTop: "0.2rem" }}>
                    {fleetRows.length} of {num(fleet.total)} licenses · sorted by 7d rewards
                  </p>
                </div>
                <button className="dz-chip" style={{ cursor: "pointer" }} data-tone="good">
                  live
                </button>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="dz-table">
                  <thead>
                    <tr>
                      <th>License / node</th>
                      <th>Stage</th>
                      <th style={{ textAlign: "right" }}>7d uptime</th>
                      <th style={{ textAlign: "right" }}>24h</th>
                      <th style={{ textAlign: "right" }}>7d</th>
                      <th style={{ textAlign: "right" }}>30d</th>
                      <th style={{ width: 90 }}>Trend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fleetRows.map((r) => (
                      <tr key={r.alias}>
                        <td>
                          <div style={{ color: "var(--text-strong)" }}>{r.alias}</div>
                          <div style={{ color: "var(--text-dim)", fontSize: "0.72rem" }}>
                            {r.license} · {r.node}
                          </div>
                        </td>
                        <td>
                          <span className="dz-chip" data-tone={stageTone(r.stage)}>
                            {r.stage}
                          </span>
                        </td>
                        <td className="dz-num" style={{ textAlign: "right", color: r.uptime && r.uptime < 0.95 ? "var(--red)" : "var(--text)" }}>
                          {r.uptime ? pct(r.uptime) : "—"}
                        </td>
                        <td className="dz-num" style={{ textAlign: "right" }}>
                          {r.r24h ? usd(r.r24h) : "—"}
                        </td>
                        <td className="dz-num" style={{ textAlign: "right" }}>
                          {r.r7d ? usd(r.r7d) : "—"}
                        </td>
                        <td className="dz-num" style={{ textAlign: "right", color: "var(--text-strong)" }}>
                          {r.r30d ? usd(r.r30d) : "—"}
                        </td>
                        <td style={{ color: r.stage === "Flagged" ? "var(--red)" : "var(--accent)" }}>
                          <div style={{ height: 22, width: 80 }}>
                            <Sparkline data={dailyRewards.slice(-8).map((v) => v * (0.5 + Math.random() * 0.5))} className="w-full h-full" />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
