// The script of the gateway's key page, the other end of keys.ts, run against stand-ins for the frames.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";

const script = readFileSync(new URL("../../node/internal/gateway/keys.js", import.meta.url), "utf8");

/** Loads the script next to a session whose page focuses `focused`, or nothing. */
function open({ focused = true, cancel = false } = {}) {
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
  const parent = { frames: [other, self, { document, KeyboardEvent }] };

  let listener = (_: object) => {};
  runInNewContext(script, { self, parent, addEventListener: (_: string, f: typeof listener) => (listener = f) });
  const post = (data: unknown, source: object = parent) => listener({ data, source });
  return { events, post, tap: (code: string) => [true, false].forEach((down) => post({ code, down })) };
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
