// The script of the gateway's key page, the other end of keys.ts, run against stand-ins for the frames.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

const script = readFileSync(new URL("../../node/internal/gateway/keys.js", import.meta.url), "utf8");

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
});

/** Loads the script next to a session whose page focuses `focused`, or nothing. */
function open({ focused = true, cancel = false, loaded = true } = {}) {
  const events: string[] = [];
  const element = (name: string) => ({
    dispatchEvent(e: { type: string; init: { code: string; key: string; charCode?: number } }) {
      events.push([name, e.type, e.init.code, e.init.key, e.init.charCode ?? ""].join(" ").trimEnd());
      return !cancel;
    },
  });
  const body = element("body");
  const document = {
    body,
    documentElement: element("root"),
    activeElement: focused ? element("focused") : body,
    querySelector: (s: string) => (s === ".xterm-helper-textarea" ? element("terminal") : null),
  };
  class KeyboardEvent {
    type: string;
    init: object;
    constructor(type: string, init: object) {
      this.type = type;
      this.init = init;
    }
  }
  const other = { get document() { throw new Error("another origin"); } };
  const self = {};
  const session = { document, KeyboardEvent };
  const posted: unknown[] = [];
  const parent = { frames: [other, self, loaded ? session : other], postMessage: (m: { tryout: string }) => posted.push(m.tryout) };

  let listener = (_: object) => {};
  runInNewContext(script, {
    self,
    parent,
    addEventListener: (_: string, f: typeof listener) => (listener = f),
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
  });
  const post = (data: unknown, source: object = parent) => listener({ data, source });
  const load = () => (parent.frames[2] = session);
  return { events, post, posted, load, tap: (code: string) => [true, false].forEach((down) => post({ code, down })) };
}

test("key page: a key is pressed, typed and released where the visitor would type", () => {
  const { events, tap } = open();
  tap("KeyA");
  tap("ArrowUp");
  assert.deepEqual(events, [
    "focused keydown KeyA a",
    "focused keypress KeyA a 97",
    "focused keyup KeyA a",
    "focused keydown ArrowUp ArrowUp",
    "focused keyup ArrowUp ArrowUp",
  ]);
});

test("key page: a terminal without the focus still gets its keys", () => {
  const { events, tap } = open({ focused: false });
  tap("Enter");
  assert.deepEqual(events, ["terminal keydown Enter Enter", "terminal keypress Enter Enter 13", "terminal keyup Enter Enter"]);
});

test("key page: says that it listens", () => {
  assert.deepEqual(open().posted, ["keys-ready"]);
});

test("key page: a held key repeats, until it is released or another one is pressed", () => {
  const { events, post } = open();
  const count = () => events.splice(0).map((e) => e.replace("focused ", ""));
  post({ code: "ArrowRight", down: true });
  mock.timers.tick(499);
  assert.equal(count().length, 1);
  for (const ms of [1, 40, 40]) mock.timers.tick(ms);
  assert.deepEqual(count(), Array(3).fill("keydown ArrowRight ArrowRight"));

  post({ code: "Space", down: true });
  count();
  mock.timers.tick(500);
  assert.deepEqual(count(), ["keydown Space", "keypress Space   32"], "the last key pressed is the one that repeats");
  post({ code: "ArrowRight", down: false });
  mock.timers.tick(40);
  assert.equal(count().length, 3, "releasing the other one changes nothing");
  post({ code: "Space", down: false });
  count();
  mock.timers.tick(1000);
  assert.deepEqual(count(), []);
});

test("key page: Shift alone does not repeat", () => {
  const { events, post } = open();
  post({ code: "ShiftLeft", down: true });
  mock.timers.tick(1000);
  assert.equal(events.length, 1);
});

test("key page: a key sent before the session is there can be pressed again", () => {
  const { events, post, load } = open({ loaded: false });
  post({ code: "ArrowUp", down: true });
  load();
  post({ code: "ArrowUp", down: true });
  assert.deepEqual(events, ["focused keydown ArrowUp ArrowUp"]);
});

test("key page: Shift gives the symbols of a US keyboard", () => {
  const { events, post } = open();
  post({ code: "ShiftLeft", down: true });
  post({ code: "Digit1", down: true });
  post({ code: "Digit0", down: true });
  assert.deepEqual(events.filter((e) => e.includes("keypress")), ["focused keypress Digit1 ! 33", "focused keypress Digit0 ) 41"]);
});

test("key page: Shift makes capitals, and a cancelled keydown types nothing", () => {
  const { events, post, tap } = open({ cancel: true });
  post({ code: "ShiftLeft", down: true });
  tap("KeyA");
  post({ code: "ShiftLeft", down: false });
  tap("KeyA");
  assert.deepEqual(events.filter((e) => e.includes("KeyA")), [
    "focused keydown KeyA A",
    "focused keyup KeyA A",
    "focused keydown KeyA a",
    "focused keyup KeyA a",
  ]);
});

test("key page: only its parent, only known keys, only changes", () => {
  const { events, post } = open();
  post({ code: "KeyA", down: true }, {});
  post({ code: "F5", down: true });
  post({ code: "KeyA", down: "yes" });
  post(null);
  post({ code: "KeyA", down: false });
  assert.deepEqual(events, []);

  post({ code: "ArrowUp", down: true });
  post({ code: "ArrowUp", down: true });
  assert.equal(events.length, 1);
});
