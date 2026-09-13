import {
  Activity,
  ArrowLeftRight,
  ArrowUpRight,
  Calendar,
  FileKey2,
  Gift,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Network,
  PackageOpen,
  Settings2,
  ShieldCheck,
  Ticket,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  WORKSPACES,
  account,
  allocations,
  balances,
  dailyRewards,
  fleet,
  fleetRows,
  num,
  payouts,
  pct,
  usd,
  usd0,
} from "./sample-data";
import { AreaChart } from "./charts";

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

export function VariationLedger() {
  return (
    <div className="dz-ledger dz-root">
      <div className="dz-app">
        <aside className="dz-side">
          <div className="dz-brand">
            <span className="dz-brand-mark" style={{ fontWeight: 700, fontSize: "1rem" }}>
              N
            </span>
            <div>
              <p className="dz-brand-name">NodeHub</p>
              <p className="dz-brand-sub">Operator account</p>
            </div>
          </div>
          <p className="dz-nav-group">Workspace</p>
          <nav className="space-y-0.5">
            {WORKSPACES.map((item, i) => {
              const Icon = navIcons[item.name];
              return (
                <a key={item.name} className="dz-nav-link" data-active={i === 0} href="#/design/ledger">
                  <Icon size={17} strokeWidth={1.9} />
                  {item.name}
                </a>
              );
            })}
          </nav>
          <div className="mt-auto pt-5">
            <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", padding: "0.6rem 0.75rem" }}>
              <span style={{ width: 34, height: 34, borderRadius: 999, background: "var(--accent-soft)", color: "var(--accent)", display: "grid", placeItems: "center" }}>
                <Wallet size={16} />
              </span>
              <div style={{ minWidth: 0 }}>
                <p style={{ fontSize: "0.8rem", color: "var(--ink)", fontWeight: 600 }}>{account.wallet}</p>
                <p style={{ fontSize: "0.7rem", color: "var(--ink-3)" }}>{account.verified}</p>
              </div>
            </div>
          </div>
        </aside>

        <div className="dz-main">
          <header className="dz-topbar">
            <div>
              <h1 style={{ color: "var(--ink)", fontSize: "1.15rem", fontWeight: 650, margin: 0, letterSpacing: "-0.02em" }}>Overview</h1>
              <p style={{ fontSize: "0.8rem", color: "var(--ink-3)", margin: "0.1rem 0 0" }}>Your rewards and network participation</p>
            </div>
            <button
              className="ml-auto dz-pill"
              data-tone="accent"
              style={{ padding: "0.5rem 0.9rem", fontSize: "0.8rem", cursor: "pointer" }}
            >
              <Calendar size={14} />
              Last 30 days
            </button>
          </header>

          <div className="dz-content">
            {/* hero balance */}
            <section className="dz-hero">
              <div style={{ display: "flex", flexWrap: "wrap", gap: "2rem", justifyContent: "space-between", position: "relative", zIndex: 1 }}>
                <div>
                  <p style={{ color: "rgba(255,255,255,0.65)", fontSize: "0.82rem", fontWeight: 500 }}>Available rewards</p>
                  <p style={{ color: "#fff", fontSize: "clamp(2.2rem,5vw,3.1rem)", fontWeight: 650, letterSpacing: "-0.04em", margin: "0.35rem 0 0" }}>
                    {usd(balances.available)}
                  </p>
                  <div style={{ display: "flex", gap: "0.6rem", marginTop: "0.75rem", flexWrap: "wrap" }}>
                    <span className="dz-pill" style={{ background: "rgba(255,255,255,0.14)", color: "#fff" }}>
                      <ArrowUpRight size={13} /> +4.2% this week
                    </span>
                    <span className="dz-pill" style={{ background: "rgba(255,255,255,0.14)", color: "#fff" }}>
                      {usd(balances.pending)} pending
                    </span>
                  </div>
                </div>
                <div style={{ display: "flex", gap: "2.5rem" }}>
                  {[
                    ["Today", balances.today],
                    ["This week", balances.week],
                    ["Lifetime", balances.lifetime],
                  ].map(([label, val]) => (
                    <div key={label as string}>
                      <p style={{ color: "rgba(255,255,255,0.6)", fontSize: "0.76rem", fontWeight: 500 }}>{label}</p>
                      <p style={{ color: "#fff", fontSize: "1.3rem", fontWeight: 600, marginTop: "0.35rem", letterSpacing: "-0.02em" }} className="dz-num">
                        {usd0(val as number)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
              <div style={{ position: "absolute", right: 0, bottom: -2, left: "40%", height: 120, color: "rgba(255,255,255,0.5)", opacity: 0.5 }}>
                <AreaChart data={dailyRewards} className="w-full h-full" fill={false} strokeWidth={1.5} />
              </div>
            </section>

            {/* metric cards */}
            <section className="dz-metric-grid" style={{ marginTop: "1.25rem" }}>
              {[
                { label: "Bound licenses", value: num(fleet.bound), tone: "pos" as const, sub: `${num(fleet.available)} available to lease` },
                { label: "Avg uptime", value: pct(fleet.avgUptime), tone: "pos" as const, sub: "0.4pt above SLA floor" },
                { label: "30-day rewards", value: usd0(fleet.rewards30d), tone: "pos" as const, sub: "+11% vs prior 30d" },
                { label: "Flagged", value: String(fleet.flagged), tone: "warn" as const, sub: "1 needs attention" },
              ].map((m) => (
                <div key={m.label} className="dz-panel" style={{ padding: "1.15rem 1.25rem" }}>
                  <p className="dz-metric-label">{m.label}</p>
                  <p className="dz-metric-value dz-num">{m.value}</p>
                  <p style={{ fontSize: "0.76rem", color: "var(--ink-3)", marginTop: "0.5rem" }}>{m.sub}</p>
                </div>
              ))}
            </section>

            {/* chart + payouts */}
            <div style={{ display: "grid", gap: "1.25rem", gridTemplateColumns: "minmax(0,1.6fr) minmax(0,1fr)", marginTop: "1.25rem" }} className="dz-grid-main">
              <div className="dz-panel" style={{ padding: "1.4rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
                  <div>
                    <p style={{ color: "var(--ink)", fontWeight: 650, fontSize: "1rem" }}>Earnings trend</p>
                    <p style={{ color: "var(--ink-3)", fontSize: "0.8rem", marginTop: "0.15rem" }}>Daily rewards · USD before fees</p>
                  </div>
                  <span className="dz-pill" data-tone="pos">
                    <ArrowUpRight size={13} /> Peak {usd0(Math.max(...dailyRewards))}
                  </span>
                </div>
                <div style={{ height: 230, marginTop: "1.25rem", color: "var(--accent)" }}>
                  <AreaChart data={dailyRewards} className="w-full h-full" strokeWidth={2.4} />
                </div>
              </div>

              <div className="dz-panel" style={{ padding: "1.4rem" }}>
                <p style={{ color: "var(--ink)", fontWeight: 650, fontSize: "1rem" }}>Recent payouts</p>
                <ul style={{ listStyle: "none", padding: 0, margin: "1rem 0 0", display: "flex", flexDirection: "column", gap: "0.15rem" }}>
                  {payouts.map((p) => (
                    <li key={p.date + p.amount} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0.6rem 0", borderBottom: "1px solid var(--line-2)" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.7rem" }}>
                        <span style={{ width: 32, height: 32, borderRadius: 9, background: "var(--pos-soft)", color: "var(--pos)", display: "grid", placeItems: "center" }}>
                          <Gift size={15} />
                        </span>
                        <div>
                          <p style={{ fontSize: "0.82rem", color: "var(--ink)", fontWeight: 550 }}>{p.source}</p>
                          <p style={{ fontSize: "0.72rem", color: "var(--ink-3)" }}>{p.date}</p>
                        </div>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <p className="dz-num" style={{ fontSize: "0.86rem", color: "var(--ink)", fontWeight: 600 }}>
                          {usd(p.amount)}
                        </p>
                        <span className="dz-pill" data-tone={p.status === "Completed" ? "pos" : "warn"} style={{ padding: "0.05rem 0.4rem", fontSize: "0.66rem" }}>
                          {p.status}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* fleet + allocations */}
            <div style={{ display: "grid", gap: "1.25rem", gridTemplateColumns: "minmax(0,1.6fr) minmax(0,1fr)", marginTop: "1.25rem" }} className="dz-grid-main">
              <div className="dz-panel" style={{ padding: "1.4rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
                  <p style={{ color: "var(--ink)", fontWeight: 650, fontSize: "1rem" }}>Fleet performance</p>
                  <a href="#/design/ledger" style={{ color: "var(--accent)", fontSize: "0.8rem", fontWeight: 600, textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "0.2rem" }}>
                    View all <ArrowUpRight size={14} />
                  </a>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table className="dz-table">
                    <thead>
                      <tr>
                        <th>License</th>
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
                            <div style={{ color: "var(--ink)", fontWeight: 550 }}>{r.alias}</div>
                            <div style={{ color: "var(--ink-3)", fontSize: "0.72rem" }}>{r.license}</div>
                          </td>
                          <td>
                            <span className="dz-pill" data-tone={r.stage === "Flagged" ? "warn" : "pos"}>
                              {r.stage}
                            </span>
                          </td>
                          <td className="dz-num" style={{ textAlign: "right", color: r.uptime && r.uptime < 0.95 ? "var(--warn)" : "var(--ink-2)" }}>
                            {r.uptime ? pct(r.uptime) : "—"}
                          </td>
                          <td className="dz-num" style={{ textAlign: "right" }}>
                            {r.r7d ? usd(r.r7d) : "—"}
                          </td>
                          <td className="dz-num" style={{ textAlign: "right", color: "var(--ink)", fontWeight: 600 }}>
                            {r.r30d ? usd(r.r30d) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="dz-panel" style={{ padding: "1.4rem" }}>
                <p style={{ color: "var(--ink)", fontWeight: 650, fontSize: "1rem" }}>Upcoming allocations</p>
                <p style={{ color: "var(--ink-3)", fontSize: "0.8rem", marginTop: "0.15rem" }}>Rewards awaiting availability</p>
                <ul style={{ listStyle: "none", padding: 0, margin: "1rem 0 0", display: "flex", flexDirection: "column", gap: "0.6rem" }}>
                  {allocations.map((a, i) => (
                    <li key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div>
                        <p style={{ fontSize: "0.82rem", color: "var(--ink)", fontWeight: 550 }}>{a.type}</p>
                        <p style={{ fontSize: "0.72rem", color: "var(--ink-3)" }}>Available {a.available}</p>
                      </div>
                      <p className="dz-num" style={{ fontSize: "0.9rem", color: "var(--ink)", fontWeight: 600 }}>
                        {usd(a.amount)}
                      </p>
                    </li>
                  ))}
                </ul>
                <div style={{ marginTop: "1.1rem", padding: "0.9rem 1rem", borderRadius: 12, background: "var(--accent-soft)" }}>
                  <p style={{ fontSize: "0.78rem", color: "var(--accent)", fontWeight: 600 }}>Next payout window</p>
                  <p style={{ fontSize: "0.76rem", color: "var(--ink-2)", marginTop: "0.2rem" }}>
                    {usd(balances.pending)} clears in ~5 days across {allocations.length} allocations.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
