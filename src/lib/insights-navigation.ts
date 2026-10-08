import { buildInsightsHash, type InsightsPeriod, type InsightsView } from "./navigation.ts";
import type { OperatorContext } from "./operator-context.ts";

/** Explicit page selections must not fall back to the account's inherited window. */
export function buildInsightsSelectionHash(input: { view: InsightsView; period: InsightsPeriod; context: OperatorContext }) {
  const [route, query] = buildInsightsHash(input).split("?");
  const params = new URLSearchParams(query);
  params.set("period", input.period);
  return `${route}?${params.toString()}`;
}
