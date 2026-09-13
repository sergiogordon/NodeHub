import {
  Activity,
  ArrowLeftRight,
  ArrowUpRight,
  FileKey2,
  Gift,
  Globe,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Network,
  PackageOpen,
  Settings2,
  ShieldCheck,
  Ticket,
  TrendingUp,
  Zap,
} from "lucide-react";
import {
  WORKSPACES,
  account,
  balances,
  bridgeReqs,
  dailyRewards,
  dailyUptime,
  fleet,
  fleetRows,
  insights,
  num,
  pct,
  usd,
  usd0,
} from "./sample-data";
import { AreaChart, Constellation, Gauge, Sparkline } from "./charts";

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

export function VariationAurora() {
  return (
    <div className="dz-aurora dz-root">
      <div className="dz-app">
        <aside className="dz-side">
          <div className="dz-brand">
            <span className="dz-brand-mark">
              <Zap size={18} strokeWidth={2.4} fill="currentColor" />
            </span>
            <div>
              <p className="dz-brand-name">NodeHub</p>
              <p className="dz-brand-sub">DePIN Console</p>
            </div>
          </div>
          <p className="dz-nav-group">Workspace</p>
          <nav className="space-y-0.5">
            {WORKSPACES.map((item, i) => {
              const Icon = navIcons[item.name];
              return (
                <a key={item.name} className="dz-nav-link" data-active={i === 0} href="#/design/aurora">
                  <Icon size={17} strokeWidth={1.9} />
                  {item.name}
                </a>
              );
            })}
          </nav>
          <div className="mt-auto pt-5">
            <div className="dz-panel" style={{ padding: "0.9rem 1rem" }}>
              <p style={{ fontSize: "0.68rem", color: "var(--text-dim)", letterSpacing: "0.08em", textTransform: "uppercase" }}>Connected</p>
              <p style={{ color: "var(--text-strong)", fontSize: "0.82rem", marginTop: "0.4rem", fontWeight: 550 }}>{account.wallet}</p>
              <p className="dz-pill" data-tone="cyan" style={{ marginTop: "0.5rem" }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--cyan)", boxShadow: "0 0 8px var(--cyan)" }} />
                {account.chain}
              </p>
            </div>
          </div>
        </aside>

        <div className="dz-main">
          <header className="dz-topbar">
            <div>
              <h1 style={{ color: "var(--text-strong)", fontSize: "1.15rem", fontWeight: 650, margin: 0, letterSpacing: "-0.02em" }}>Overview</h1>
              <p style={{ fontSize: "0.8rem", color: "var(--text-dim)", margin: "0.1rem 0 0" }}>Your slice of the Unetwork mesh</p>
            </div>
            <button className="ml-auto dz-pill" data-tone="violet" style={{ padding: "0.5rem 0.9rem", fontSize: "0.8rem", cursor: "pointer" }}>
              <Globe size={14} /> Mainnet
            </button>
          </header>

          <div className="dz-content">
            {/* hero */}
            <section className="dz-hero">
              <div style={{ display: "flex", flexWrap: "wrap", gap: "1.5rem", justifyContent: "space-between", alignItems: "center", position: "relative", zIndex: 1 }}>
                <div style={{ maxWidth: "36ch" }}>
                  <span className="dz-pill" data-tone="cyan">
                    <Activity size={13} /> Network healthy
                  </span>
                  <p style={{ color: "var(--text-dim)", fontSize: "0.85rem", marginTop: "1rem", fontWeight: 500 }}>Available rewards</p>
                  <p style={{ color: "var(--text-strong)", fontSize: "clamp(2.2rem,5vw,3rem)", fontWeight: 650, letterSpacing: "-0.04em", margin: "0.3rem 0 0" }} className="dz-num">
                    {usd(balances.available)}
                  </p>
                  <div style={{ display: "flex", gap: "0.6rem", marginTop: "1rem", flexWrap: "wrap" }}>
                    <span className="dz-pill" data-tone="cyan">
                      <ArrowUpRight size={13} /> +{usd(balances.today)} today
                    </span>
                    <span className="dz-pill" data-tone="violet">
                      {num(fleet.bound)} nodes live
                    </span>
                  </div>
                </div>
                <div style={{ color: "var(--cyan)", width: 180, height: 180, flexShrink: 0 }}>
                  <Constellation className="w-full h-full" seed={9} />
                </div>
              </div>
            </section>

            {/* metrics */}
            <section className="dz-metric-grid" style={{ marginTop: "1.25rem" }}>
              {[
                { label: "Bound licenses", value: num(fleet.bound), spark: [110, 114, 118, 120, 124, 126, 128], tone: "cyan" },
                { label: "7-day rewards", value: usd0(fleet.rewards7d), spark: dailyRewards.slice(-7), tone: "violet" },
                { label: "Avg uptime", value: pct(fleet.avgUptime), spark: dailyUptime.slice(-10), tone: "cyan" },
                { label: "In transit", value: `${bridgeReqs.filter((b) => b.status === "In transit").length}`, spark: [1, 0, 2, 1, 1, 2, 1], tone: "pink" },
              ].map((m) => (
                <div key={m.label} className="dz-panel" style={{ padding: "1.15rem 1.25rem" }}>
                  <p className="dz-metric-label">{m.label}</p>
                  <p className="dz-metric-value dz-num">{m.value}</p>
                  <div className={m.tone === "violet" ? "dz-glow-violet" : m.tone === "pink" ? "" : "dz-glow-cyan"} style={{ height: 30, marginTop: "0.6rem", color: m.tone === "pink" ? "var(--pink)" : undefined }}>
                    <Sparkline data={m.spark} className="w-full h-full" />
                  </div>
                </div>
              ))}
            </section>

            {/* reward flow + uptime gauge */}
            <div style={{ display: "grid", gap: "1.25rem", gridTemplateColumns: "minmax(0,1.7fr) minmax(0,1fr)", marginTop: "1.25rem" }} className="dz-grid-main">
              <div className="dz-panel" style={{ padding: "1.4rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
                  <div>
                    <p style={{ color: "var(--text-strong)", fontWeight: 650, fontSize: "1rem" }}>Reward flow</p>
                    <p style={{ color: "var(--text-dim)", fontSize: "0.8rem", marginTop: "0.15rem" }}>30-day daily rewards</p>
                  </div>
                  <span className="dz-pill" data-tone="cyan">
                    <ArrowUpRight size={13} /> +11%
                  </span>
                </div>
                <div style={{ height: 220, marginTop: "1.25rem", color: "var(--cyan)" }}>
                  <AreaChart data={dailyRewards} className="w-full h-full" strokeWidth={2.4} />
                </div>
              </div>

              <div className="dz-panel" style={{ padding: "1.4rem", display: "flex", flexDirection: "column" }}>
                <p style={{ color: "var(--text-strong)", fontWeight: 650, fontSize: "1rem" }}>Fleet uptime</p>
                <div style={{ position: "relative", display: "grid", placeItems: "center", marginTop: "auto", marginBottom: "auto", color: "var(--violet)" }}>
                  <Gauge value={fleet.avgUptime} size={168} stroke={11} trackClassName="dz-gauge-track" />
                  <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
                    <div style={{ textAlign: "center" }}>
                      <p className="dz-num" style={{ fontSize: "1.7rem", fontWeight: 650, color: "var(--text-strong)" }}>
                        {pct(fleet.avgUptime)}
                      </p>
                      <p style={{ fontSize: "0.7rem", color: "var(--text-dim)" }}>30-day avg</p>
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.74rem", color: "var(--text-dim)", marginTop: "0.5rem" }}>
                  <span>best {pct(fleet.bestUptime)}</span>
                  <span style={{ color: "var(--pink)" }}>worst {pct(fleet.worstUptime)}</span>
                </div>
              </div>
            </div>

            {/* fleet table + insights */}
            <div style={{ display: "grid", gap: "1.25rem", gridTemplateColumns: "minmax(0,1.7fr) minmax(0,1fr)", marginTop: "1.25rem" }} className="dz-grid-main">
              <div className="dz-panel" style={{ padding: "1.4rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
                  <p style={{ color: "var(--text-strong)", fontWeight: 650, fontSize: "1rem" }}>Top nodes</p>
                  <a href="#/design/aurora" style={{ color: "var(--cyan)", fontSize: "0.8rem", fontWeight: 600, textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "0.2rem" }}>
                    All nodes <ArrowUpRight size={14} />
                  </a>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table className="dz-table">
                    <thead>
                      <tr>
                        <th>Node</th>
                        <th>Stage</th>
                        <th style={{ textAlign: "right" }}>Uptime</th>
                        <th style={{ textAlign: "right" }}>7d</th>
                        <th style={{ textAlign: "right" }}>30d</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fleetRows.slice(0, 7).map((r) => (
                        <tr key={r.alias}>
                          <td>
                            <div style={{ color: "var(--text-strong)", fontWeight: 550 }}>{r.alias}</div>
                            <div style={{ color: "var(--text-dim)", fontSize: "0.72rem" }}>{r.node}</div>
                          </td>
                          <td>
                            <span className="dz-pill" data-tone={r.stage === "Flagged" ? "pink" : r.stage === "Available" ? "violet" : "cyan"}>
                              {r.stage}
                            </span>
                          </td>
                          <td className="dz-num" style={{ textAlign: "right", color: r.uptime && r.uptime < 0.95 ? "var(--pink)" : "var(--text)" }}>
                            {r.uptime ? pct(r.uptime) : "—"}
                          </td>
                          <td className="dz-num" style={{ textAlign: "right" }}>
                            {r.r7d ? usd(r.r7d) : "—"}
                          </td>
                          <td className="dz-num" style={{ textAlign: "right", color: "var(--text-strong)", fontWeight: 600 }}>
                            {r.r30d ? usd(r.r30d) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="dz-panel" style={{ padding: "1.4rem" }}>
                <p style={{ color: "var(--text-strong)", fontWeight: 650, fontSize: "1rem" }}>Insights</p>
                <ul style={{ listStyle: "none", padding: 0, margin: "1rem 0 0", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
                  {insights.map((s) => (
                    <li key={s.title} style={{ padding: "0.85rem 0.95rem", borderRadius: 12, border: "1px solid var(--line)", background: "rgba(122,137,190,0.05)" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: "50%",
                            background: s.tone === "watch" ? "var(--pink)" : s.tone === "good" ? "var(--cyan)" : "var(--violet)",
                            boxShadow: `0 0 8px ${s.tone === "watch" ? "var(--pink)" : s.tone === "good" ? "var(--cyan)" : "var(--violet)"}`,
                          }}
                        />
                        <p style={{ color: "var(--text-strong)", fontSize: "0.84rem", fontWeight: 600 }}>{s.title}</p>
                      </div>
                      <p style={{ color: "var(--text-dim)", fontSize: "0.78rem", marginTop: "0.4rem", lineHeight: 1.5 }}>{s.body}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
