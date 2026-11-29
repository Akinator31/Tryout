// The activity page's figures: the status line, the outcome shares, the
// chart's scale and day labels, from the API's report. Pure, so tests need
// no clock and no time zone.
import type { ActivityReport, VisitOutcome } from "./model.ts";
import { strings } from "./strings.ts";

/** The periods the page offers, in days. */
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

/** Every outcome, in the order the bar and its legend show them. */
export const OUTCOMES: readonly VisitOutcome[] = ["visitor_ended", "time_limit", "left_queue", "start_failed", "stopped"];

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** A median as the page shows it: "0 s", "48 s", "5 min 30 s", "7 min", "1 h 5 min"; a dash when null. */
export function duration(ms: number | null): string {
  if (ms === null) return strings.common.none;

  const s = Math.round(ms / SECOND);
  if (s < 60) return `${s} s`;
  if (s < 3600) return joinUnits(Math.floor(s / 60), "min", s % 60, "s");
  return joinUnits(Math.floor(s / 3600), "h", Math.floor((s % 3600) / 60), "min");
}

/** "5 min 30 s", or "5 min" when the smaller unit is zero. */
function joinUnits(big: number, bigUnit: string, small: number, smallUnit: string): string {
  return small === 0 ? `${big} ${bigUnit}` : `${big} ${bigUnit} ${small} ${smallUnit}`;
}

/** The line above the chart: visits, sessions with their median, and the visits lost, over the report's days. */
export function activitySummary(report: ActivityReport): string {
  const t = report.total;
  return strings.activity.summary(report.days.length, t.visits, t.sessions, duration(t.median_session_ms), t.left_queue, t.start_failed);
}

/** One outcome's share of the visits, for the bar and its legend. */
export interface OutcomeShare {
  outcome: VisitOutcome;
  label: string;
  count: number;
  /** Whole percent of the visits, rounded; 0 without visits. */
  percent: number;
}

/** Every outcome with its count and share, in OUTCOMES order. */
export function outcomeShares(outcomes: Record<VisitOutcome, number>): OutcomeShare[] {
  const total = OUTCOMES.reduce((sum, o) => sum + (outcomes[o] ?? 0), 0);

  return OUTCOMES.map((outcome) => {
    const count = outcomes[outcome] ?? 0;
    const percent = total === 0 ? 0 : Math.round((count / total) * 100);
    return { outcome, label: strings.activity.outcomes[outcome], count, percent };
  });
}

/**
 * The top of the chart's scale and its gridlines: steps of 1, 2 or 5 times a
 * power of ten, about three of them up to the busiest day ("0, 10, 20, 30").
 * At least 2, so a quiet period still shows a scale.
 */
export function chartScale(maxVisits: number): { top: number; ticks: number[] } {
  const target = Math.max(2, maxVisits);
  const magnitude = 10 ** Math.floor(Math.log10(target / 3));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s * 3 >= target)!;
  const top = Math.ceil(target / step) * step;

  return { top, ticks: Array.from({ length: top / step + 1 }, (_, i) => i * step) };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** A YYYY-MM-DD day under the chart: "15 Nov". */
export function shortDay(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${day} ${MONTHS[month - 1].slice(0, 3)}`;
}

/** A YYYY-MM-DD day in the tooltip: "15 November". */
export function longDay(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

/** The browser's time zone, which the report's days follow; UTC when unknown. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
