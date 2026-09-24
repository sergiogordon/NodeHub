// Shared geometry for the 770px-wide chart viewBox used by the account and
// per-license history charts. Keep the plot aligned with the fixed testable
// percentage axes and the labels at the edges of that viewBox.
export const CHART_START_X = 85;
export const CHART_SPAN_X = 650;
export const CHART_END_X = CHART_START_X + CHART_SPAN_X;
export const CHART_CENTER_X = CHART_START_X + CHART_SPAN_X / 2;
// Keep daily bars visually substantial on short windows while allowing dense
// histories to retain a readable gap between adjacent dates.
export const CHART_MAX_BAR_WIDTH = 52;
