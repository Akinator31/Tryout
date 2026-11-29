// The admin API's activity route over HTTP: the report of a period, in the
// admin's time zone, and the refusal of a malformed query.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { activityRoutes } from "../../src/admin/activity.ts";
import { createActivity } from "../../src/activity/activity.ts";
import { signedInAdmin } from "../support/admin.ts";
import { fakeClock, freshDb } from "../support/support.ts";

const NOON = Date.UTC(2026, 10, 29, 12);

/** An admin listener with the activity route, over two visits to cli today: one session of 5 min, one left. */
async function setup(t: TestContext) {
  const db = await freshDb();
  t.after(() => db.close());
  const activity = await createActivity({ db, now: fakeClock(NOON).now, retentionDays: 395 });

  await activity.record({ project: "cli", node: "n1", arrivedAt: NOON, startedAt: NOON + 1000, endedAt: NOON + 301_000, outcome: "visitor_ended", gpu: false });
  await activity.record({ project: "cli", node: "n1", arrivedAt: NOON, endedAt: NOON + 60_000, outcome: "left_queue", gpu: false });

  return signedInAdmin(t, db, activityRoutes({ activity }));
}

test("activity reports the period in snake_case", async (t) => {
  const { call } = await setup(t);

  const res = await call("/admin/api/activity?days=7&tz=Europe%2FParis");

  assert.equal(res.status, 200);
  assert.equal(res.body.days.length, 7);
  assert.deepEqual(res.body.days.at(-1), { date: "2026-11-29", visits: 2, sessions: 1 });
  assert.deepEqual(res.body.outcomes, { visitor_ended: 1, time_limit: 0, left_queue: 1, start_failed: 0, stopped: 0 });
  const figures = { visits: 2, sessions: 1, median_session_ms: 300_000, median_wait_ms: 1000, left_queue: 1, start_failed: 0 };
  assert.deepEqual(res.body.total, figures);
  assert.deepEqual(res.body.projects, [{ project: "cli", gpu: false, ...figures }]);
});

test("activity filters by project and defaults to 30 days in UTC", async (t) => {
  const { call } = await setup(t);

  const res = await call("/admin/api/activity?project=gui");

  assert.equal(res.status, 200);
  assert.equal(res.body.days.length, 30);
  assert.equal(res.body.total.visits, 0);
});

test("an empty project means every project", async (t) => {
  const { call } = await setup(t);

  const res = await call("/admin/api/activity?project=");
  assert.equal(res.body.total.visits, 2);
});

test("activity refuses a bad period or time zone", async (t) => {
  const { call } = await setup(t);

  for (const query of ["days=0", "days=367", "days=7.5", "days=x", "tz=Mars%2FOlympus", "tz=", "tz=%2B01%3A00", "tz=-05"]) {
    const res = await call(`/admin/api/activity?${query}`);
    assert.equal(res.status, 400, query);
  }
});
