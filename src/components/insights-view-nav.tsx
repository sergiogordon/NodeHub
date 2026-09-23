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
  return <nav className="insights-view-nav" aria-label="Insights views">
    {views.map(view => <a
      key={view.key}
      href={operatorContextHref(buildInsightsHash({ view: view.key, context }))}
      aria-current={active === view.key ? "page" : undefined}
    >{view.label}</a>)}
  </nav>;
}
