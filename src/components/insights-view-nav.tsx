import { useEffect, useRef, useState } from "react";
import type { InsightsView } from "../lib/navigation";
import { buildInsightsHash } from "../lib/navigation";
import { operatorContextHref, type OperatorContext } from "../lib/operator-context";
import "./insights-view-nav.css";

const views: Array<{ key: InsightsView; label: string }> = [
  { key: "overview", label: "Insights overview" },
  { key: "network", label: "Network incentives" },
  { key: "reward-review", label: "Reward review" },
];

export function InsightsViewNav({ active, context }: { active: InsightsView; context: OperatorContext }) {
  const nav = useRef<HTMLElement>(null);
  // Cue for tabs scrolled out of view: the right edge fades only while more tabs remain.
  const [moreAhead, setMoreAhead] = useState(false);
  useEffect(() => {
    const element = nav.current;
    if (!element) return;
    const measure = () => setMoreAhead(element.scrollWidth - element.clientWidth - element.scrollLeft > 2);
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => { element.removeEventListener("scroll", measure); observer?.disconnect(); };
  }, []);
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>("[aria-current='page']")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return <nav ref={nav} className="insights-view-nav" data-more-ahead={moreAhead ? "true" : undefined} aria-label="Insights views">
    {views.map(view => <a
      key={view.key}
      href={operatorContextHref(buildInsightsHash({ view: view.key, context }))}
      aria-current={active === view.key ? "page" : undefined}
    >{view.label}</a>)}
  </nav>;
}
