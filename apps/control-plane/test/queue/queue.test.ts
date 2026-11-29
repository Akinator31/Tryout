// The queue, through its interface only: caps, promotion, heartbeat loss,
// maximum age, start failures and timeouts, several instances on one
// database, watching and per-client limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createQueue,
  RateLimitedError,
  UnknownProjectError,
  type QueueConfig,
  type FinishedVisit,
  type QueueDeps,
  type StartOutcome,
  type TicketView,
} from "../../src/queue/queue.ts";
import type { Query } from "../../src/db/db.ts";
import { eventually, fakeClock, fakeRuntime, freshDb } from "../support/support.ts";

const config: QueueConfig = {
  nodes: { n1: { maxSessions: 3 } },
  projects: {
    cli: { node: "n1", maxSessions: 2, maxAgeS: 600 },
    gui: { node: "n1", maxSessions: 2, maxAgeS: 600 },
  },
};

/**
 * A queue on a fresh database, with a fake clock and runtime. `active` waits
 * for a ticket to become active; `joinAll` joins one ticket per project, in
 * order. Disposing it closes the database.
 */
async function setup(opts: { manual?: boolean; config?: QueueConfig } & Pick<QueueDeps, "nodeUp" | "nodeGpu" | "onStart" | "onEnd"> = {}) {
  const db = await freshDb();
  const clock = fakeClock();
  const fake = fakeRuntime(opts);
  const queue = await createQueue({
    db,
    config: opts.config ?? config,
    runtime: fake.runtime,
    now: clock.now,
    nodeUp: opts.nodeUp,
    nodeGpu: opts.nodeGpu,
    onStart: opts.onStart,
    onEnd: opts.onEnd,
  });

  const active = (t: string) => eventually(() => queue.poll(t), (v) => v?.state === "active");
  const joinAll = async (projects: string[], client?: string) => {
    const views: TicketView[] = [];
    for (const p of projects) views.push(await queue.join(p, client));
    return views;
  };

  return { db, clock, fake, queue, active, joinAll, [Symbol.asyncDispose]: () => db.close() };
}

test("a visitor gets a session URL when a slot is free", async () => {
  await using s = await setup();
  const { ticket } = await s.queue.join("cli");

  const view = await s.active(ticket);
  assert.equal(view?.state, "active");
  assert.match(view?.url ?? "", /^https:\/\/n1\.test\/s\/[a-z2-7]{26}\/$/);
});

test("visitors beyond the project cap wait in line with their position", async () => {
  await using s = await setup();
  const [a, b, c, d] = await s.joinAll(["cli", "cli", "cli", "cli"]);
  await s.active(a.ticket);
  await s.active(b.ticket);

  assert.deepEqual(await s.queue.poll(c.ticket), { ticket: c.ticket, state: "waiting", position: 1 });
  assert.deepEqual(await s.queue.poll(d.ticket), { ticket: d.ticket, state: "waiting", position: 2 });
});

test("leaving stops the session and gives the slot to the next visitor", async () => {
  await using s = await setup();
  const a = await s.queue.join("cli");
  await s.queue.join("cli");
  const c = await s.queue.join("cli");
  await s.active(a.ticket);
  const sessionsBefore = new Set(s.fake.running);

  assert.equal((await s.queue.release(a.ticket))?.state, "ended");
  assert.equal((await s.active(c.ticket))?.state, "active");
  assert.equal(s.fake.running.size, 2);
  assert.ok([...sessionsBefore].some((id) => !s.fake.running.has(id)), "a's session was stopped");
});

test("the node cap applies across projects", async () => {
  await using s = await setup(); // n1 allows 3 sessions; cli and gui allow 2 each
  const tickets = await s.joinAll(["cli", "cli", "gui"]);
  for (const t of tickets) await s.active(t.ticket);

  const fourth = await s.queue.join("gui");
  assert.deepEqual(await s.queue.poll(fourth.ticket), { ticket: fourth.ticket, state: "waiting", position: 1 });
});

test("a visitor who stops polling for 30 s loses their session or their place", async () => {
  await using s = await setup();
  const a = await s.queue.join("cli");
  const b = await s.queue.join("cli");
  const waitingThenSilent = await s.queue.join("cli");
  const waitingAndPolling = await s.queue.join("cli");
  await s.active(a.ticket);
  await s.active(b.ticket);

  s.clock.advance(20_000);
  await s.queue.poll(b.ticket);
  await s.queue.poll(waitingAndPolling.ticket);
  s.clock.advance(15_000); // a and waitingThenSilent: 35 s without a heartbeat
  await s.queue.tick();

  assert.equal((await s.queue.poll(a.ticket))?.state, "ended");
  assert.equal((await s.queue.poll(waitingThenSilent.ticket))?.state, "ended");
  assert.equal((await s.queue.poll(b.ticket))?.state, "active");
  assert.equal((await s.active(waitingAndPolling.ticket))?.state, "active");
  assert.equal(s.fake.running.size, 2);
});

test("a session shows its remaining time and ends at the project's maximum age", async () => {
  await using s = await setup(); // cli: maxAgeS = 600
  const a = await s.queue.join("cli");
  await s.active(a.ticket);

  for (let elapsed = 0; elapsed < 590_000; elapsed += 10_000) {
    s.clock.advance(10_000);
    await s.queue.poll(a.ticket);
  }
  assert.equal((await s.queue.poll(a.ticket))?.endsInS, 10);

  s.clock.advance(10_000);
  await s.queue.poll(a.ticket);
  await s.queue.tick();
  assert.equal((await s.queue.poll(a.ticket))?.state, "ended");
  assert.equal(s.fake.running.size, 0);
});

test("a failed start ends the ticket with an error and frees the slot", async () => {
  await using s = await setup({ manual: true });
  const a = await s.queue.join("cli");
  await s.queue.join("cli");
  const c = await s.queue.join("cli");
  assert.equal((await s.queue.poll(a.ticket))?.state, "starting");

  s.fake.pending[0].reject(new Error("image pull failed"));
  const failed = await eventually(() => s.queue.poll(a.ticket), (v) => v?.state === "ended");
  assert.deepEqual(failed, { ticket: a.ticket, state: "ended", error: "Could not start the session." });

  const promoted = await eventually(() => s.queue.poll(c.ticket), (v) => v?.state === "starting");
  assert.equal(promoted?.state, "starting");
});

test("a session that finishes starting after the visitor left is stopped", async () => {
  await using s = await setup({ manual: true });
  const a = await s.queue.join("cli");
  await s.queue.release(a.ticket);

  s.fake.pending[0].resolve("https://n1.test/s/late/");
  await eventually(async () => s.fake.running.size, (n) => n === 0);
  assert.equal(s.fake.running.size, 0);
  assert.equal((await s.queue.poll(a.ticket))?.state, "ended");
});

test("a start that never completes times out and frees the slot", async () => {
  await using s = await setup({ manual: true });
  const a = await s.queue.join("cli");

  for (let elapsed = 0; elapsed <= 180_000; elapsed += 10_000) {
    s.clock.advance(10_000);
    await s.queue.poll(a.ticket);
  }
  await s.queue.tick();

  const timedOut = { ticket: a.ticket, state: "ended", error: "Could not start the session." };
  assert.deepEqual(await s.queue.poll(a.ticket), timedOut);
  assert.equal(s.fake.running.size, 0);
});

test("joining tells the visitor their position right away", async () => {
  await using s = await setup({ manual: true });
  await s.queue.join("cli");
  await s.queue.join("cli");

  const third = await s.queue.join("cli");
  assert.deepEqual(third, { ticket: third.ticket, state: "waiting", position: 1 });
});

test("unknown projects are refused and unknown tickets do not exist", async () => {
  await using s = await setup();
  await assert.rejects(s.queue.join("nope"), UnknownProjectError);
  assert.equal(await s.queue.poll("doesnotexist"), null);
  assert.equal(await s.queue.release("doesnotexist"), null);
});

test("ended tickets are forgotten after five minutes", async () => {
  await using s = await setup();
  const a = await s.queue.join("cli");
  await s.queue.release(a.ticket);

  s.clock.advance(4 * 60_000);
  await s.queue.tick();
  assert.equal((await s.queue.poll(a.ticket))?.state, "ended");

  s.clock.advance(2 * 60_000);
  await s.queue.tick();
  assert.equal(await s.queue.poll(a.ticket), null);
});

test("a session whose start fails after the visitor left is cleaned up", async () => {
  await using s = await setup({ manual: true });
  const a = await s.queue.join("cli");
  await s.queue.release(a.ticket);

  s.fake.pending[0].reject(new Error("never became ready"));
  const cleaned = await eventually(async () => s.fake.running.size, (n) => n === 0);
  assert.equal(cleaned, 0);
});

test("two control plane instances sharing a database never exceed the caps", async () => {
  await using s = await setup({ manual: true }); // cli allows 2 sessions
  const other = await createQueue({ db: s.db, config, runtime: s.fake.runtime, now: s.clock.now });

  const views = await Promise.all(
    Array.from({ length: 8 }, (_, i) => (i % 2 ? other : s.queue).join("cli")),
  );

  const states = await Promise.all(views.map((v) => s.queue.poll(v.ticket)));
  assert.equal(states.filter((v) => v?.state === "starting").length, 2);
  assert.equal(states.filter((v) => v?.state === "waiting").length, 6);
});

// Watching: the push channel behind SSE.

/** Records every view delivered to its listener. */
function recorder() {
  const views: (TicketView | null)[] = [];
  const last = () => views.at(-1);
  return { views, last, listener: (v: TicketView | null) => void views.push(v) };
}

test("a watcher gets the current view at once, then every change without polling", async () => {
  await using s = await setup();
  const a = await s.queue.join("cli");
  await s.queue.join("cli");
  const c = await s.queue.join("cli");
  await s.active(a.ticket);

  const rec = recorder();
  await s.queue.watch(c.ticket, rec.listener);
  assert.deepEqual(rec.views, [{ ticket: c.ticket, state: "waiting", position: 1 }]);

  await s.queue.release(a.ticket);
  const v = await eventually(async () => rec.last(), (v) => v?.state === "active");
  assert.match(v?.url ?? "", /^https:\/\/n1\.test\/s\//);
});

test("watchers see their position move up when someone ahead leaves", async () => {
  await using s = await setup();
  const [a, , , d] = await s.joinAll(["cli", "cli", "cli", "cli"]);
  await s.active(a.ticket);

  const rec = recorder();
  await s.queue.watch(d.ticket, rec.listener);
  assert.equal(rec.last()?.position, 2);

  await s.queue.release(a.ticket);
  const v = await eventually(async () => rec.last(), (v) => v?.position === 1);
  assert.equal(v?.position, 1);
});

test("a watched ticket keeps its place without polling, until the watcher leaves", async () => {
  await using s = await setup();
  await s.queue.join("cli");
  await s.queue.join("cli");
  const watched = await s.queue.join("cli");
  const silent = await s.queue.join("cli");
  const unwatch = await s.queue.watch(watched.ticket, () => {});

  s.clock.advance(35_000);
  await s.queue.tick();
  assert.equal((await s.queue.poll(silent.ticket))?.state, "ended");
  // The two silent tickets ahead were lost too, so the watched one moved up.
  assert.equal((await s.active(watched.ticket))?.state, "active");

  unwatch();
  s.clock.advance(35_000);
  await s.queue.tick();
  assert.equal((await s.queue.poll(watched.ticket))?.state, "ended");
});

test("watchers get a fresh view every 10 s even when nothing changes", async () => {
  await using s = await setup();
  const a = await s.queue.join("cli");
  await s.active(a.ticket);

  const rec = recorder();
  await s.queue.watch(a.ticket, rec.listener);
  const before = rec.views.length;

  s.clock.advance(10_000);
  await s.queue.tick();
  const v = await eventually(async () => rec.views.length, (n) => n > before);
  assert.ok(v > before);
  assert.equal(rec.last()?.endsInS, 590);
});

test("a ticket released on another instance reaches its watcher, which then stops", async () => {
  await using s = await setup();
  const other = await createQueue({ db: s.db, config, runtime: s.fake.runtime, now: s.clock.now });
  const a = await s.queue.join("cli");
  await s.active(a.ticket);

  const rec = recorder();
  await s.queue.watch(a.ticket, rec.listener);

  await other.release(a.ticket);
  await eventually(async () => rec.last(), (v) => v?.state === "ended");

  const count = rec.views.length;
  s.clock.advance(10_000);
  await s.queue.tick();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(rec.views.length, count, "no view after the ended one");
});

// Per-client limits. The client key is the visitor's IP address
// (or IPv6 /64), resolved by the HTTP layer.

const limited = (live: number, max: number, windowMs = 60_000): QueueConfig => ({
  ...config,
  limits: { liveTicketsPerClient: live, newTicketsPerClient: { max, windowMs } },
});

/** Asserts that a join was refused by a per-client limit; returns the error. */
async function refused(p: Promise<unknown>): Promise<RateLimitedError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof RateLimitedError, String(e));
    return e;
  }
  assert.fail("join was accepted");
}

test("a client cannot hold more live tickets than the limit; leaving frees one", async () => {
  await using s = await setup({ config: limited(3, 100) });
  const mine = await s.joinAll(["cli", "gui", "cli"], "1.2.3.4");

  const e = await refused(s.queue.join("cli", "1.2.3.4"));
  assert.equal(e.limit, "live_tickets");
  assert.equal(e.retryAfterS, 30);

  await s.queue.join("cli", "5.6.7.8"); // other clients are not affected
  await s.queue.release(mine[0].ticket);
  await s.queue.join("cli", "1.2.3.4");
});

test("tickets lost to a missing heartbeat no longer count as live", async () => {
  await using s = await setup({ config: limited(1, 100) });
  await s.queue.join("cli", "1.2.3.4");
  await refused(s.queue.join("cli", "1.2.3.4"));

  s.clock.advance(31_000);
  await s.queue.tick();
  await s.queue.join("cli", "1.2.3.4");
});

test("a client cannot create more tickets than the limit within the window", async () => {
  await using s = await setup({ config: limited(100, 3) });
  for (let i = 0; i < 3; i++) {
    const v = await s.queue.join("cli", "1.2.3.4");
    await s.queue.release(v.ticket); // released tickets still count towards the rate
    s.clock.advance(10_000);
  }

  const e = await refused(s.queue.join("cli", "1.2.3.4"));
  assert.equal(e.limit, "new_tickets");
  assert.equal(e.retryAfterS, 30, "the first ticket leaves the window 30 s from now");

  s.clock.advance(30_000);
  await s.queue.join("cli", "1.2.3.4");
  await refused(s.queue.join("cli", "1.2.3.4"));
});

test("zero disables a limit, and a join without a client key is never limited", async () => {
  await using s = await setup({ config: limited(0, 0) });
  for (let i = 0; i < 6; i++) await s.queue.join("cli", "1.2.3.4");

  await using t = await setup({ config: limited(1, 1) });
  for (let i = 0; i < 3; i++) await t.queue.join("cli");
});

test("limits hold across control plane instances under concurrent joins", async () => {
  await using s = await setup({ config: limited(2, 100) });
  const other = await createQueue({ db: s.db, config: limited(2, 100), runtime: s.fake.runtime, now: s.clock.now });

  const results = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) => (i % 2 ? other : s.queue).join("cli", "1.2.3.4")),
  );

  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  for (const r of results) if (r.status === "rejected") assert.ok(r.reason instanceof RateLimitedError);
});

// Node health and what the queue reports to metrics.

test("no session starts on a node that is down; its visitors wait and start once it is back", async () => {
  let up = false;
  await using s = await setup({ nodeUp: () => up });
  const a = await s.queue.join("cli");

  await s.queue.tick();
  assert.deepEqual(await s.queue.poll(a.ticket), { ticket: a.ticket, state: "waiting", position: 1 });

  up = true;
  await s.queue.tick();
  assert.equal((await s.active(a.ticket))?.state, "active");
});

// GPU slots: a GPU project also takes one of its node's GPU sessions.

const gpuConfig: QueueConfig = {
  nodes: { n1: { maxSessions: 4 } },
  projects: {
    game: { node: "n1", maxSessions: 3, maxAgeS: 600, gpu: true },
    cli: { node: "n1", maxSessions: 3, maxAgeS: 600 },
  },
};

test("GPU sessions start within the node's GPU sessions; the others wait", async () => {
  await using s = await setup({ config: gpuConfig, nodeGpu: () => ({ sessions: 2, inUse: 0 }) });
  const [a, b, c] = await s.joinAll(["game", "game", "game"]);
  await s.active(a.ticket);
  await s.active(b.ticket);

  assert.deepEqual(await s.queue.poll(c.ticket), { ticket: c.ticket, state: "waiting", position: 1 });
});

test("sessions without a GPU do not take GPU slots, nor wait behind GPU ones", async () => {
  await using s = await setup({ config: gpuConfig, nodeGpu: () => ({ sessions: 1, inUse: 0 }) });
  const [game, cli, waitingGame, otherCli] = await s.joinAll(["game", "cli", "game", "cli"]);

  for (const t of [game, cli, otherCli]) await s.active(t.ticket);
  assert.equal((await s.queue.poll(waitingGame.ticket))?.state, "waiting");
});

test("a freed GPU slot goes to the next GPU visitor", async () => {
  await using s = await setup({ config: gpuConfig, nodeGpu: () => ({ sessions: 1, inUse: 0 }) });
  const [a, b] = await s.joinAll(["game", "game"]);
  await s.active(a.ticket);

  await s.queue.release(a.ticket);
  assert.equal((await s.active(b.ticket))?.state, "active");
});

test("a GPU project waits on a node without a GPU, and starts once the node reports one", async () => {
  let gpu = 0;
  await using s = await setup({ config: gpuConfig, nodeGpu: () => ({ sessions: gpu, inUse: 0 }) });
  const a = await s.queue.join("game");

  await s.queue.tick();
  assert.deepEqual(await s.queue.poll(a.ticket), { ticket: a.ticket, state: "waiting", position: 1 });

  gpu = 2;
  await s.queue.tick();
  assert.equal((await s.active(a.ticket))?.state, "active");
});

test("GPU sessions the agent reports in use count even without their tickets", async () => {
  // Two GPU sessions the tickets do not know of, such as sessions started before an upgrade.
  await using s = await setup({ config: gpuConfig, nodeGpu: () => ({ sessions: 2, inUse: 2 }) });
  const [game, cli] = await s.joinAll(["game", "cli"]);

  await s.active(cli.ticket);
  assert.equal((await s.queue.poll(game.ticket))?.state, "waiting");
});

test("a session keeps its GPU slot after its project stops asking for a GPU", async () => {
  await using s = await setup({ config: gpuConfig, nodeGpu: () => ({ sessions: 1, inUse: 0 }) });
  const a = await s.queue.join("game");
  await s.active(a.ticket);

  const other = { node: "n1", maxSessions: 1, maxAgeS: 600, gpu: true };
  await s.queue.configure({ ...gpuConfig, projects: { game: { ...gpuConfig.projects.game, gpu: false }, other } });
  const b = await s.queue.join("other");

  await s.queue.tick();
  assert.equal((await s.queue.poll(b.ticket))?.state, "waiting");
});

test("stats count every configured project's tickets by state", async () => {
  await using s = await setup({ manual: true }); // cli allows 2 sessions
  const [a] = await s.joinAll(["cli", "cli", "cli"]);
  s.fake.pending[0].resolve("https://n1.test/s/a/");
  await s.active(a.ticket);

  assert.deepEqual(await s.queue.stats(), {
    cli: { waiting: 1, starting: 1, active: 1 },
    gui: { waiting: 0, starting: 0, active: 0 },
  });
});

test("stats by node count every configured node's tickets by state", async () => {
  await using s = await setup({ manual: true });
  await s.queue.configure({ ...config, nodes: { n1: { maxSessions: 3 }, n2: { maxSessions: 3 } } });
  const [a] = await s.joinAll(["cli", "cli", "gui"]);
  s.fake.pending[0].resolve("https://n1.test/s/a/");
  await s.active(a.ticket);

  assert.deepEqual(await s.queue.stats("node"), {
    n1: { waiting: 0, starting: 2, active: 1 },
    n2: { waiting: 0, starting: 0, active: 0 },
  });
});

test("every start reports its outcome and duration", async () => {
  const outcomes: StartOutcome[] = [];
  await using s = await setup({ manual: true, onStart: (o) => void outcomes.push(o) });
  const [ok, failed] = await s.joinAll(["cli", "gui"]);
  const left = await s.queue.join("gui");

  s.clock.advance(1500);
  s.fake.pending[0].resolve("https://n1.test/s/ok/");
  s.fake.pending[1].reject(new Error("image pull failed"));
  await s.active(ok.ticket);
  await eventually(async () => outcomes.length, (n) => n === 2);

  await s.queue.release(left.ticket);
  s.fake.pending[2].resolve("https://n1.test/s/late/");
  await eventually(async () => outcomes.length, (n) => n === 3);

  const settledAtOnce = outcomes.slice(0, 2).sort((x, y) => x.project.localeCompare(y.project));
  assert.deepEqual(settledAtOnce, [
    { project: "cli", result: "ok", seconds: 1.5 },
    { project: "gui", result: "error", seconds: 1.5 },
  ]);
  assert.deepEqual(outcomes[2], { project: "gui", result: "abandoned", seconds: 1.5 });
  assert.equal((await s.queue.poll(failed.ticket))?.state, "ended");
});

test("a start that completes after its deadline expired the ticket reports a timeout", async () => {
  const outcomes: StartOutcome[] = [];
  await using s = await setup({ manual: true, onStart: (o) => void outcomes.push(o) });
  const a = await s.queue.join("cli");

  for (let elapsed = 0; elapsed <= 180_000; elapsed += 10_000) {
    s.clock.advance(10_000);
    await s.queue.poll(a.ticket);
  }
  await s.queue.tick();
  s.fake.pending[0].resolve("https://n1.test/s/late/");

  await eventually(async () => outcomes.length, (n) => n === 1);
  assert.equal(outcomes[0]?.result, "timeout");
});

test("a start that outlives its deadline reports a timeout", async () => {
  const outcomes: StartOutcome[] = [];
  await using s = await setup({ manual: true, onStart: (o) => void outcomes.push(o) });
  const a = await s.queue.join("cli");

  for (let elapsed = 0; elapsed <= 180_000; elapsed += 10_000) {
    s.clock.advance(10_000);
    await s.queue.poll(a.ticket);
  }
  await s.queue.tick();
  s.fake.pending[0].reject(new Error("aborted"));

  await eventually(async () => outcomes.length, (n) => n === 1);
  assert.equal(outcomes[0]?.result, "timeout");
});

// ---------- new settings applied while running ----------

test("a paused project refuses new tickets and keeps the ones it has", async () => {
  await using s = await setup();
  const [a, b, c] = await s.joinAll(["cli", "cli", "cli"]);
  await s.active(a.ticket);

  await s.queue.configure({ ...config, projects: { ...config.projects, cli: { ...config.projects.cli, enabled: false } } });
  await assert.rejects(s.queue.join("cli"), UnknownProjectError);
  assert.equal((await s.queue.poll(b.ticket))?.state, "active");
  assert.equal((await s.queue.poll(c.ticket))?.state, "waiting");

  await s.queue.release(a.ticket);
  assert.equal((await s.active(c.ticket))?.state, "active", "queued visitors still get their turn");
});

test("removing a project ends its tickets as stopped, without an error, and stops its sessions", async () => {
  await using s = await setup();
  const [a, b, c] = await s.joinAll(["cli", "cli", "cli"]);
  const [other] = await s.joinAll(["gui"]);
  await s.active(a.ticket);
  await s.active(b.ticket);

  await s.queue.configure({ ...config, projects: { gui: config.projects.gui } });
  for (const t of [a, b, c]) assert.deepEqual(await s.queue.poll(t.ticket), { ticket: t.ticket, state: "ended", reason: "stopped" });
  assert.equal(s.fake.running.size, 1, "only the other project's session is left");
  assert.equal((await s.active(other.ticket))?.state, "active");
  await assert.rejects(s.queue.join("cli"), UnknownProjectError);
});

test("a higher cap promotes waiting visitors at once; a lower one evicts nobody", async () => {
  await using s = await setup();
  const [a, b, c] = await s.joinAll(["cli", "cli", "cli"]);
  await s.active(a.ticket);
  await s.active(b.ticket);

  await s.queue.configure({ ...config, projects: { ...config.projects, cli: { ...config.projects.cli, maxSessions: 3 } } });
  assert.equal((await s.active(c.ticket))?.state, "active");

  await s.queue.configure({ ...config, projects: { ...config.projects, cli: { ...config.projects.cli, maxSessions: 1 } } });
  for (const t of [a, b, c]) assert.equal((await s.queue.poll(t.ticket))?.state, "active");
});

test("a project moved to another node starts its next sessions there", async () => {
  await using s = await setup();
  const two: QueueConfig = { ...config, nodes: { n1: { maxSessions: 3 }, n2: { maxSessions: 3 } } };
  await s.queue.configure(two);
  const [a, b, c] = await s.joinAll(["cli", "cli", "cli"]);
  await s.active(a.ticket);

  await s.queue.configure({ ...two, projects: { ...two.projects, cli: { ...two.projects.cli, node: "n2" } } });
  assert.match((await s.queue.poll(b.ticket))?.url ?? "", /^https:\/\/n1\.test\//, "a running session stays");

  await s.queue.release(a.ticket);
  assert.match((await s.active(c.ticket))?.url ?? "", /^https:\/\/n2\.test\//);
});

test("the live tickets are listed by project and queue order, without session URLs", async () => {
  await using s = await setup();
  const [a, b, c] = await s.joinAll(["cli", "cli", "cli"]);
  s.clock.advance(1000);
  const [g] = await s.joinAll(["gui"]);
  await s.active(a.ticket);
  await s.active(b.ticket);
  await s.active(g.ticket);
  const released = await s.queue.join("cli");
  await s.queue.release(released.ticket);

  const list = await s.queue.list();
  assert.deepEqual(
    list.map((t) => [t.ticket, t.project, t.node, t.state, t.position]),
    [
      [a.ticket, "cli", "n1", "active", undefined],
      [b.ticket, "cli", "n1", "active", undefined],
      [c.ticket, "cli", "n1", "waiting", 1],
      [g.ticket, "gui", "n1", "active", undefined],
    ],
  );
  assert.deepEqual(list[0], { ticket: a.ticket, project: "cli", node: "n1", state: "active", createdAt: 1_000_000, startedAt: 1_000_000, endsAt: 1_600_000 });
  assert.deepEqual(list[2], { ticket: c.ticket, project: "cli", node: "n1", state: "waiting", position: 1, createdAt: 1_000_000 });
});

test("an operator stop ends a ticket in any live state as stopped and frees its slot", async () => {
  await using s = await setup({ manual: true });
  const [a, b, c, d] = await s.joinAll(["cli", "cli", "cli", "cli"]);
  s.fake.pending[0].resolve("https://n1.test/s/a/");
  await s.active(a.ticket);

  assert.deepEqual(await s.queue.stop(a.ticket), { project: "cli" }); // active
  assert.deepEqual(await s.queue.stop(b.ticket), { project: "cli" }); // starting
  assert.deepEqual(await s.queue.stop(d.ticket), { project: "cli" }); // waiting
  for (const t of [a, b, d]) assert.deepEqual(await s.queue.poll(t.ticket), { ticket: t.ticket, state: "ended", reason: "stopped" });
  assert.equal(s.fake.running.size, 0);

  assert.equal((await s.queue.poll(c.ticket))?.state, "starting", "the freed slot goes to the next visitor");
  assert.equal(await s.queue.stop(a.ticket), null, "already ended");
  assert.equal(await s.queue.stop("nope"), null);
});

test("a visitor leaving is not reported as stopped", async () => {
  await using s = await setup();
  const a = await s.queue.join("cli");
  assert.deepEqual(await s.queue.release(a.ticket), { ticket: a.ticket, state: "ended" });
});

test("a start the operator stops is reported as stopped, not abandoned", async () => {
  const outcomes: StartOutcome[] = [];
  await using s = await setup({ manual: true, onStart: (o) => void outcomes.push(o) });
  const a = await s.queue.join("cli");

  await s.queue.stop(a.ticket);
  s.fake.pending[0].resolve("https://n1.test/s/a/");
  await eventually(async () => outcomes.length, (n) => n === 1);

  assert.equal(outcomes[0].result, "stopped");
});

/** A queue that collects the visits it reports as they end. */
async function recording(opts: { manual?: boolean } = {}) {
  const visits: FinishedVisit[] = [];
  const s = await setup({ ...opts, onEnd: async (v) => void visits.push(v) });
  return Object.assign(s, { visits });
}

test("a finished visit is reported once, with its times and without its client", async () => {
  await using s = await recording();
  const a = await s.queue.join("cli", "203.0.113.9");
  await s.active(a.ticket);

  s.clock.advance(60_000);
  await s.queue.release(a.ticket);
  await s.queue.release(a.ticket);

  assert.deepEqual(s.visits, [
    { project: "cli", node: "n1", arrivedAt: 1_000_000, startedAt: 1_000_000, endedAt: 1_060_000, outcome: "visitor_ended", gpu: false },
  ]);
});

test("each way a visit ends is reported as its outcome", async () => {
  await using s = await recording({ manual: true });
  const timeLimit = await s.queue.join("cli");
  const failed = await s.queue.join("cli");
  const left = await s.queue.join("cli");
  const stopped = await s.queue.join("gui");

  s.fake.pending[0].resolve("https://n1.test/s/a/");
  await s.active(timeLimit.ticket);
  s.fake.pending[1].reject(new Error("image pull failed"));
  await eventually(() => s.queue.poll(failed.ticket), (v) => v?.state === "ended");
  await s.queue.release(left.ticket);
  await s.queue.stop(stopped.ticket);

  for (let elapsed = 0; elapsed < 600_000; elapsed += 10_000) {
    s.clock.advance(10_000);
    await s.queue.poll(timeLimit.ticket);
  }
  await s.queue.tick();

  const outcomes = s.visits.map((v) => [v.outcome, v.startedAt !== undefined]);
  assert.deepEqual(outcomes, [
    ["start_failed", false],
    ["left_queue", false],
    ["stopped", false],
    ["time_limit", true],
  ]);
});

test("a failure to record a visit is logged and does not stop the queue", async () => {
  const logs: string[] = [];
  const db = await freshDb();
  const fake = fakeRuntime();
  const queue = await createQueue({
    db,
    config,
    runtime: fake.runtime,
    log: (msg) => void logs.push(msg),
    onEnd: () => Promise.reject(new Error("disk full")),
  });

  const a = await queue.join("cli");
  assert.deepEqual(await queue.release(a.ticket), { ticket: a.ticket, state: "ended" });
  assert.ok(logs.includes("visit not recorded"));
  await db.close();
});

test("a ticket that ends while the scheduler promotes it stays ended and starts no session", async () => {
  const db = await freshDb();
  const fake = fakeRuntime();
  let leaving: string | null = null;

  /** Ends the leaving ticket right before the scheduler promotes it, as a release on another connection would. */
  const racing = (q: Query): Query => async (text, params) => {
    if (leaving && text.includes("SET state = 'starting'")) {
      await q(`UPDATE tickets SET state = 'ended', ended_at = 1 WHERE id = $1`, [leaving]);
      leaving = null;
    }
    return q(text, params);
  };
  const queue = await createQueue({
    db: { ...db, tx: (fn) => db.tx((q) => fn(racing(q))) },
    config: { nodes: { n1: { maxSessions: 1 } }, projects: { cli: { node: "n1", maxSessions: 1, maxAgeS: 600 } } },
    runtime: fake.runtime,
  });

  const a = await queue.join("cli");
  const b = await queue.join("cli");
  leaving = b.ticket;
  await queue.release(a.ticket);

  assert.equal((await queue.poll(b.ticket))?.state, "ended");
  assert.equal(fake.running.size, 0);
  await db.close();
});
