import { test } from "node:test";
import assert from "node:assert/strict";
import { keysUrl, parseKeyMessage } from "../src/keys.ts";

test("key message: a key pressed or released, and nothing more", () => {
  assert.deepEqual(parseKeyMessage({ tryout: "key", code: "Space", down: true, extra: 1 }), { code: "Space", down: true });
  assert.deepEqual(parseKeyMessage({ tryout: "key", code: "ArrowUp", down: false }), { code: "ArrowUp", down: false });
});

test("key message: anything else is ignored", () => {
  for (const data of [
    null,
    "key",
    {},
    { code: "Space", down: true },
    { tryout: "other", code: "Space", down: true },
    { tryout: "key", code: 32, down: true },
    { tryout: "key", code: "Space" },
    { tryout: "key", code: "Space", down: 1 },
  ]) {
    assert.equal(parseKeyMessage(data), null);
  }
});

test("key page: under the session, by path or by host", () => {
  assert.equal(keysUrl("https://node.example/s/abc/"), "https://node.example/s/abc/.tryout/keys");
  assert.equal(keysUrl("https://node.example/s/abc"), "https://node.example/s/abc/.tryout/keys");
  assert.equal(keysUrl("https://abc.sbx.example/"), "https://abc.sbx.example/.tryout/keys");
});
