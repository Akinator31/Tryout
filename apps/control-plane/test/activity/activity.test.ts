// The activity, through its interface only: visits recorded as they end,
// figures per day, outcome and project in the admin's time zone, and the
// retention that prunes old visits or turns recording off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createActivity, type ActivityReport } from "../../src/activity/activity.ts";
import type { FinishedVisit } from "../../src/queue/queue.ts";
import { fakeClock, freshDb } from "../support/support.ts";

const DAY = 86_400_000;
const MIN = 60_000;

/** 2026-11-29 12:00 UTC: 13:00 in Paris, 01:00 the next day in Auckland. */
const NOON = Date.UTC(2026, 10, 29, 12);

/** An activity on a fresh database, its clock at NOON. */
async function setup(retentionDays = 395) {
  const db = await freshDb();
  const clock = fakeClock(NOON);
  const activity = await createActivity({ db, now: clock.now, retentionDays });
  return { db, clock, activity, [Symbol.asyncDispose]: () => db.close() };
}

/** A visit to `project` that arrived at `arrivedAt`, waited 1 min, then ran for 5 min and ended by the visitor. */
function visit(arrivedAt: number, over: Partial<FinishedVisit> = {}): FinishedVisit {
  return {
    project: "cli",
    node: "n1",
    arrivedAt,
    startedAt: arrivedAt + MIN,
    endedAt: arrivedAt + 6 * MIN,
    outcome: "visitor_ended",
    gpu: false,
    ...over,
  };
}

/** A visit that left the queue after `waitMs`, never started. */
const left = (arrivedAt: number, waitMs = MIN, project = "cli"): FinishedVisit =>
  visit(arrivedAt, { project, startedAt: undefined, endedAt: arrivedAt + waitMs, outcome: "left_queue" });

/** The report's days with at least one visit. */
const busyDays = (r: ActivityReport) => r.days.filter((d) => d.visits > 0);

test("a report covers the period's days, today included, with zeros for quiet days", async () => {
  await using s = await setup();
  await s.activity.record(visit(NOON - 2 * DAY));
  await s.activity.record(left(NOON - 2 * DAY));
  await s.activity.record(visit(NOON));

  const report = await s.activity.report({ days: 7, timeZone: "UTC" });

  assert.equal(report.days.length, 7);
  assert.equal(report.days[0].date, "2026-11-23");
  assert.equal(report.days[6].date, "2026-11-29");
  assert.deepEqual(busyDays(report), [
    { date: "2026-11-27", visits: 2, sessions: 1 },
    { date: "2026-11-29", visits: 1, sessions: 1 },
  ]);
});

test("visits before the period are left out", async () => {
  await using s = await setup();
  await s.activity.record(visit(Date.UTC(2026, 10, 22, 23, 59)));
  await s.activity.record(visit(Date.UTC(2026, 10, 23, 0, 0)));

  const report = await s.activity.report({ days: 7, timeZone: "UTC" });
  assert.equal(report.total.visits, 1);
});

test("days follow the admin's time zone", async () => {
  await using s = await setup();
  await s.activity.record(visit(Date.UTC(2026, 10, 28, 23, 30)));

  const utc = await s.activity.report({ days: 7, timeZone: "UTC" });
  const auckland = await s.activity.report({ days: 7, timeZone: "Pacific/Auckland" });

  assert.equal(busyDays(utc)[0].date, "2026-11-28");
  assert.equal(busyDays(auckland)[0].date, "2026-11-29");
  assert.equal(auckland.days.at(-1)!.date, "2026-11-30");
});

test("outcomes are counted, every one present even at zero", async () => {
  await using s = await setup();
  await s.activity.record(visit(NOON));
  await s.activity.record(visit(NOON, { outcome: "time_limit" }));
  await s.activity.record(left(NOON));
  await s.activity.record(visit(NOON, { startedAt: undefined, outcome: "start_failed" }));

  const report = await s.activity.report({ days: 7, timeZone: "UTC" });
  assert.deepEqual(report.outcomes, { visitor_ended: 1, time_limit: 1, left_queue: 1, start_failed: 1, stopped: 0 });
});

test("per project: visits, sessions, medians over started visits, left and failed", async () => {
  await using s = await setup();
  await s.activity.record(visit(NOON, { startedAt: NOON + 0, endedAt: NOON + 4 * MIN }));
  await s.activity.record(visit(NOON, { startedAt: NOON + 2 * MIN, endedAt: NOON + 10 * MIN }));
  await s.activity.record(left(NOON, 30 * MIN));
  await s.activity.record(visit(NOON, { project: "gui", startedAt: undefined, outcome: "start_failed", gpu: true }));

  const report = await s.activity.report({ days: 7, timeZone: "UTC" });

  assert.deepEqual(report.projects, [
    { project: "cli", gpu: false, visits: 3, sessions: 2, medianSessionMs: 6 * MIN, medianWaitMs: MIN, left: 1, failed: 0 },
    { project: "gui", gpu: true, visits: 1, sessions: 0, medianSessionMs: null, medianWaitMs: null, left: 0, failed: 1 },
  ]);
  assert.deepEqual(report.total, { visits: 4, sessions: 2, medianSessionMs: 6 * MIN, medianWaitMs: MIN, left: 1, failed: 1 });
});

test("a report for one project counts only its visits", async () => {
  await using s = await setup();
  await s.activity.record(visit(NOON));
  await s.activity.record(left(NOON, MIN, "gui"));

  const report = await s.activity.report({ days: 7, timeZone: "UTC", project: "gui" });

  assert.equal(report.total.visits, 1);
  assert.deepEqual(report.projects.map((p) => p.project), ["gui"]);
  assert.equal(report.outcomes.left_queue, 1);
  assert.equal(report.outcomes.visitor_ended, 0);
});

test("an empty period reports zeros and no project", async () => {
  await using s = await setup();

  const report = await s.activity.report({ days: 30, timeZone: "UTC" });

  assert.equal(report.days.length, 30);
  assert.equal(busyDays(report).length, 0);
  assert.deepEqual(report.projects, []);
  assert.deepEqual(report.total, { visits: 0, sessions: 0, medianSessionMs: null, medianWaitMs: null, left: 0, failed: 0 });
});

test("pruning deletes visits older than the retention", async () => {
  await using s = await setup(10);
  await s.activity.record(visit(NOON - 11 * DAY));
  await s.activity.record(visit(NOON - 9 * DAY));

  await s.activity.prune();

  const report = await s.activity.report({ days: 30, timeZone: "UTC" });
  assert.equal(report.total.visits, 1);
});

test("a retention of 0 records nothing and pruning deletes every visit", async () => {
  await using s = await setup();
  await s.activity.record(visit(NOON));

  s.activity.configure(0);
  await s.activity.record(visit(NOON));
  await s.activity.prune();

  const report = await s.activity.report({ days: 7, timeZone: "UTC" });
  assert.equal(report.total.visits, 0);
});

test("the table survives a second instance migrating the same database", async () => {
  await using s = await setup();
  await s.activity.record(visit(NOON));

  const other = await createActivity({ db: s.db, now: s.clock.now, retentionDays: 395 });

  const report = await other.report({ days: 7, timeZone: "UTC" });
  assert.equal(report.total.visits, 1);
});
