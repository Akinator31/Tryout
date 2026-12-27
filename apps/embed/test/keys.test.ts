import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { isKeysReady, KeyRelay, keyFromParent, keysUrl, READY_TIMEOUT_MS, type Key } from "../src/keys.ts";

const parent = {} as Window;
const framed = { parent, self: {} };
const space: Key = { code: "Space", down: true };

test("key message: a key pressed or released, and nothing more", () => {
  const read = (data: unknown) => keyFromParent({ source: parent, data }, framed);

  assert.deepEqual(read({ tryout: "key", code: "Space", down: true, extra: 1 }), space);
  assert.deepEqual(read({ tryout: "key", code: "ArrowUp", down: false }), { code: "ArrowUp", down: false });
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
    assert.equal(read(data), null);
  }
});

test("key message: only from the page that frames the embed page", () => {
  const data = { tryout: "key", ...space };

  assert.equal(keyFromParent({ source: {} as Window, data }, framed), null, "another frame, such as the session");
  assert.equal(keyFromParent({ source: null, data }, framed), null);
  assert.equal(keyFromParent({ source: parent, data }, { parent, self: parent }), null, "not framed at all");
});

test("key page: under the session, by path or by host", () => {
  assert.equal(keysUrl("https://node.example/s/abc/"), "https://node.example/s/abc/.tryout/keys");
  assert.equal(keysUrl("https://node.example/s/abc"), "https://node.example/s/abc/.tryout/keys");
  assert.equal(keysUrl("https://abc.sbx.example/"), "https://abc.sbx.example/.tryout/keys");
});

test("key page: ready when it says so", () => {
  assert.equal(isKeysReady({ tryout: "keys-ready" }), true);
  for (const data of [null, "keys-ready", {}, { tryout: "key" }]) assert.equal(isKeysReady(data), false);
});

/** A relay to stand-in key pages, which note what they receive. */
function relay() {
  const pages: { keys: Key[]; removed: boolean; ready: () => void }[] = [];
  const keys = new KeyRelay((ready) => {
    const page = { keys: [] as Key[], removed: false, ready };
    pages.push(page);
    return { post: (key) => void page.keys.push(key), remove: () => void (page.removed = true) };
  });
  return { keys, pages };
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
});

test("relay: opens the key page at the first key and holds the keys until it listens", () => {
  const { keys, pages } = relay();
  assert.equal(pages.length, 0);

  keys.send(space);
  keys.send({ code: "Space", down: false });
  assert.deepEqual([pages.length, pages[0].keys.length], [1, 0]);

  pages[0].ready();
  keys.send(space);
  assert.deepEqual(pages[0].keys.map((k) => k.down), [true, false, true]);
  mock.timers.tick(READY_TIMEOUT_MS);
  assert.equal(pages[0].removed, false);
});

test("relay: a key page that never answers is opened again by the next key, without the old keys", () => {
  const { keys, pages } = relay();
  keys.send(space);
  mock.timers.tick(READY_TIMEOUT_MS);
  assert.equal(pages[0].removed, true);

  keys.send({ code: "Enter", down: true });
  pages[0].ready();
  assert.equal(pages[1].keys.length, 0, "an answer from the removed page counts for nothing");
  pages[1].ready();
  assert.deepEqual(pages[1].keys, [{ code: "Enter", down: true }]);
});

test("relay: closing removes the key page and what was waiting", () => {
  const { keys, pages } = relay();
  keys.send(space);
  keys.close();
  pages[0].ready();
  assert.deepEqual([pages[0].removed, pages[0].keys.length], [true, 0]);
});
