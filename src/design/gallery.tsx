import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import "./gallery.css";
import { VariationSignal } from "./variation-signal";
import { VariationLedger } from "./variation-ledger";
import { VariationAurora } from "./variation-aurora";

type Concept = {
  id: string;
  index: string;
  name: string;
  tag: string;
  desc: string;
  swatches: string[];
};

const CONCEPTS: Concept[] = [
  {
    id: "signal",
    index: "01",
    name: "Signal",
    tag: "Command center / telemetry",
    desc: "A terminal-grade ops console. Monospace data, hairline panels, phosphor-green status semantics, and a live fleet ticker. Built for operators who read numbers all day.",
    swatches: ["#07090a", "#111516", "#4ade80", "#f5a623"],
  },
  {
    id: "ledger",
    index: "02",
    name: "Ledger",
    tag: "Financial-grade clarity",
    desc: "Calm, high-legibility finance aesthetic. A hero balance, generous whitespace, one confident cobalt accent, and numbers that feel like a statement you trust.",
    swatches: ["#f6f5f2", "#16181d", "#1a52f0", "#0f8a4f"],
  },
  {
    id: "aurora",
    index: "03",
    name: "Aurora",
    tag: "DePIN depth",
    desc: "A spatial, networked feel for a decentralized fleet. Layered glass surfaces, a cyan-violet duotone, and a constellation motif that treats your nodes as a living mesh.",
    swatches: ["#080a14", "#141827", "#3ee7d1", "#8b7dff"],
  },
];

function subroute(hash: string) {
  const m = hash.replace(/^#\/design\/?/, "");
  return m || "";
}

function Landing() {
  return (
    <div className="dz-landing">
      <p className="dz-landing-kicker">NodeHub · Revamp concepts</p>
      <h1 className="dz-landing-title">Three directions for the signed-in console.</h1>
      <p className="dz-landing-sub">
        Each concept re-imagines the operator experience end to end — the workspace navigation, the Overview
        dashboard, and the dense fleet and rewards views — with its own brand language, palette, and typography.
        They render with representative fleet data so you can feel the direction, then pick one to roll across all
        thirteen workspaces.
      </p>
      <div className="dz-landing-grid">
        {CONCEPTS.map((c) => (
          <a key={c.id} className="dz-concept" href={`#/design/${c.id}`}>
            <div className="dz-concept-swatches">
              {c.swatches.map((s) => (
                <span key={s} style={{ background: s }} />
              ))}
            </div>
            <p className="dz-concept-index">{c.index}</p>
            <p className="dz-concept-name">{c.name}</p>
            <p className="dz-concept-tag">{c.tag}</p>
            <p className="dz-concept-desc">{c.desc}</p>
            <span className="dz-concept-cta">
              View prototype <ArrowRight size={15} />
            </span>
          </a>
        ))}
      </div>
    </div>
  );
}

export function DesignGallery() {
  const [route, setRoute] = useState(() => subroute(typeof window === "undefined" ? "" : window.location.hash));

  useEffect(() => {
    const update = () => setRoute(subroute(window.location.hash));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  useEffect(() => {
    document.title = route ? `${route} · NodeHub concepts` : "NodeHub · Revamp concepts";
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [route]);

  return (
    <div className="dz-root">
      <div className="dz-switcher">
        <a href="#/design" className="dz-switcher-brand" style={{ textDecoration: "none" }}>
          NodeHub <span>revamp concepts</span>
        </a>
        <div className="dz-tabs" role="tablist" aria-label="Concept variations">
          <a className="dz-tab" data-active={route === ""} href="#/design" role="tab">
            Gallery
          </a>
          {CONCEPTS.map((c) => (
            <a key={c.id} className="dz-tab" data-active={route === c.id} href={`#/design/${c.id}`} role="tab">
              {c.index} {c.name}
            </a>
          ))}
        </div>
        <a
          href="#/overview"
          className="dz-tab dz-hide-sm"
          style={{ border: "1px solid rgba(255,255,255,0.14)" }}
        >
          Back to live app
        </a>
      </div>
      {route === "signal" ? (
        <VariationSignal />
      ) : route === "ledger" ? (
        <VariationLedger />
      ) : route === "aurora" ? (
        <VariationAurora />
      ) : (
        <Landing />
      )}
    </div>
  );
}
