// The Activity page over a fake API: the report of the period, the filters,
// the recording-off state and the retention edit.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { browserTimeZone } from "../../src/activity.ts";
import { renderAdmin, signedIn, type Routes } from "./support.tsx";

const TZ = encodeURIComponent(browserTimeZone());

/** A report over `n` days ending 2026-11-29, with cli-hello's figures and the given total visits. */
function report(n: number, visits = 3) {
  const days = Array.from({ length: n }, (_, i) => {
    const date = new Date(Date.UTC(2026, 10, 29 - (n - 1 - i))).toISOString().slice(0, 10);
    return { date, visits: i === n - 1 ? visits : 0, sessions: i === n - 1 ? 2 : 0 };
  });
  const figures = { visits, sessions: 2, median_session_ms: 330_000, median_wait_ms: 48_000, left_queue: 1, start_failed: 0 };

  return {
    days,
    outcomes: { visitor_ended: 2, time_limit: 0, left_queue: 1, start_failed: 0, stopped: 0 },
    total: figures,
    projects: visits === 0 ? [] : [{ project: "cli-hello", gpu: false, ...figures }],
  };
}

const DOC = { nodes: { local: { max_sessions: 4 } }, projects: { "cli-hello": { node: "local", max_sessions: 2 }, rtype: { node: "local", max_sessions: 1, gpu: true } } };

/** A signed-in admin with DOC (plus `activity`) at revision 15 and the given activity routes. */
function routes(activity: Routes, settings: object = {}) {
  return signedIn({ "GET settings": { status: 200, body: { revision: 15, document: { ...DOC, ...settings } } }, ...activity });
}

test("the page shows the period's status line, days, outcomes and projects", async () => {
  renderAdmin("/admin/activity", routes({ [`GET activity?days=30&tz=${TZ}`]: { status: 200, body: report(30) } }));

  expect(await screen.findByText("3 visits in the last 30 days. 2 sessions, median 5 min 30 s. 1 left the queue, 0 failed to start.")).toBeTruthy();
  expect(screen.getAllByRole("listitem", { name: /^\d+ (October|November): / })).toHaveLength(30);
  expect(screen.getByRole("listitem", { name: "29 November: 3 visits, 2 sessions" })).toBeTruthy();
  expect(screen.getByText("Ended by the visitor")).toBeTruthy();

  const table = screen.getByRole("table", { name: "Activity" });
  expect(within(table).getByText("cli-hello")).toBeTruthy();
  expect(within(table).getByText("48 s")).toBeTruthy();
});

test("the period and project filters ask for their report", async () => {
  const user = userEvent.setup();
  const { calls } = renderAdmin(
    "/admin/activity",
    routes({
      [`GET activity?days=30&tz=${TZ}`]: { status: 200, body: report(30) },
      [`GET activity?days=7&tz=${TZ}`]: { status: 200, body: report(7) },
      [`GET activity?days=7&tz=${TZ}&project=rtype`]: { status: 200, body: report(7, 0) },
    }),
  );

  await user.click(await screen.findByRole("tab", { name: "7 days" }));
  expect(await screen.findByText(/in the last 7 days/)).toBeTruthy();

  await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "rtype");
  expect(await screen.findByText("No visit in the last 7 days.")).toBeTruthy();
  expect(calls.some((c) => c.path === `activity?days=7&tz=${TZ}&project=rtype`)).toBe(true);
});

test("a retention of 0 shows that recording is off", async () => {
  renderAdmin("/admin/activity", routes({ [`GET activity?days=30&tz=${TZ}`]: { status: 200, body: report(30, 0) } }, { activity: { retention_days: 0 } }));

  expect(await screen.findByText("Recording is off")).toBeTruthy();
  expect(screen.getByText("No visit in the last 30 days.")).toBeTruthy();
});

test("changing the retention joins the settings draft", async () => {
  const user = userEvent.setup();
  renderAdmin("/admin/activity", routes({ [`GET activity?days=30&tz=${TZ}`]: { status: 200, body: report(30) } }));

  const field = await screen.findByRole("textbox", { name: "Keep visits for" });
  expect((field as HTMLInputElement).value).toBe("395");

  await user.clear(field);
  await user.type(field, "90");
  expect(await screen.findByRole("button", { name: "Review 1 change" })).toBeTruthy();
});
