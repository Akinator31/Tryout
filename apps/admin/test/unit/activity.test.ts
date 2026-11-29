// The activity page's figures: durations, the status line, outcome shares,
// the chart's scale and its day labels.
import assert from "node:assert/strict";
import { test } from "node:test";
import { activitySummary, chartScale, duration, longDay, outcomeShares, shortDay } from "../../src/activity.ts";
import type { ActivityReport } from "../../src/model.ts";

const S = 1000;

test("medians read in their two largest units, a dash when no visit started", () => {
  assert.equal(duration(0), "0 s");
  assert.equal(duration(48 * S), "48 s");
  assert.equal(duration(330 * S), "5 min 30 s");
  assert.equal(duration(420 * S), "7 min");
  assert.equal(duration(3900 * S), "1 h 5 min");
  assert.equal(duration(null), "—");
});

/** A report whose total is `total`, with no day nor project. */
const reportOf = (total: Partial<ActivityReport["total"]>, days = 30): ActivityReport => ({
  days: Array.from({ length: days }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, visits: 0, sessions: 0 })),
  outcomes: { visitor_ended: 0, time_limit: 0, left_queue: 0, start_failed: 0, stopped: 0 },
  total: { visits: 0, sessions: 0, median_session_ms: null, median_wait_ms: null, left_queue: 0, start_failed: 0, ...total },
  projects: [],
});

test("the status line counts visits, sessions and losses, or says there was none", () => {
  const busy = reportOf({ visits: 312, sessions: 255, median_session_ms: 330 * S, left_queue: 54, start_failed: 3 });
  assert.equal(activitySummary(busy), "312 visits in the last 30 days. 255 sessions, median 5 min 30 s. 54 left the queue, 3 failed to start.");

  const one = reportOf({ visits: 1, sessions: 1, median_session_ms: 60 * S }, 7);
  assert.equal(activitySummary(one), "1 visit in the last 7 days. 1 session, median 1 min. 0 left the queue, 0 failed to start.");
  assert.equal(activitySummary(reportOf({}, 90)), "No visit in the last 90 days.");
});

test("outcome shares keep every outcome, in order, with rounded percents", () => {
  const shares = outcomeShares({ visitor_ended: 201, time_limit: 50, left_queue: 54, start_failed: 3, stopped: 4 });

  assert.deepEqual(
    shares.map((s) => [s.label, s.count, s.percent]),
    [
      ["Ended by the visitor", 201, 64],
      ["Time limit reached", 50, 16],
      ["Left the queue", 54, 17],
      ["Failed to start", 3, 1],
      ["Stopped by an admin", 4, 1],
    ],
  );
  assert.ok(outcomeShares({ visitor_ended: 0, time_limit: 0, left_queue: 0, start_failed: 0, stopped: 0 }).every((s) => s.percent === 0));
});

test("the chart's scale rounds the busiest day up to steps of 1, 2 or 5", () => {
  assert.deepEqual(chartScale(22), { top: 30, ticks: [0, 10, 20, 30] });
  assert.deepEqual(chartScale(20), { top: 20, ticks: [0, 10, 20] });
  assert.deepEqual(chartScale(5), { top: 6, ticks: [0, 2, 4, 6] });
  assert.deepEqual(chartScale(0), { top: 2, ticks: [0, 1, 2] });
  assert.deepEqual(chartScale(140), { top: 150, ticks: [0, 50, 100, 150] });
});

test("days read as day and month", () => {
  assert.equal(shortDay("2026-11-05"), "5 Nov");
  assert.equal(longDay("2026-11-15"), "15 November");
});
