// Keys sent by the page that frames the embed, for a visitor without a keyboard: a portfolio
// may draw a pad on a phone. The session is on another origin, where this page cannot press
// anything, so a small page of the node does it (see the gateway's keys.js). No DOM here.

/** A key pressed or released, named by `KeyboardEvent.code`. */
export interface Key {
  code: string;
  down: boolean;
}

/** What a message event says, and what this page is framed by. */
type Received = Pick<MessageEvent, "source" | "data">;
type Framed = { parent: unknown; self: unknown };

/**
 * Reads `{ tryout: "key", code, down }` from the page that frames this one, and null from anyone
 * else. Which pages may frame it is settled by its policy's frame-ancestors (`embed_frame_ancestors`).
 */
export function keyFromParent({ source, data }: Received, { parent, self }: Framed): Key | null {
  if (parent === self || source !== parent) return null;
  if (typeof data !== "object" || data === null) return null;
  const { tryout, code, down } = data as Record<string, unknown>;
  if (tryout !== "key" || typeof code !== "string" || typeof down !== "boolean") return null;

  return { code, down };
}

/** Whether a message is the one the key page sends once it listens. */
export function isKeysReady(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as Record<string, unknown>).tryout === "keys-ready";
}

/** The address of the node's key page for a session. */
export function keysUrl(sessionUrl: string): string {
  return new URL(".tryout/keys", sessionUrl.endsWith("/") ? sessionUrl : `${sessionUrl}/`).href;
}

/** The key page once framed: an iframe, or a stand-in in the tests. */
export interface KeyPage {
  post(key: Key): void;
  remove(): void;
}

/** How long the key page has to say that it listens. */
export const READY_TIMEOUT_MS = 3000;

/**
 * The way to the key page of one session. The page is opened at the first key, and the keys wait
 * until it listens. If it stays silent (lost request, node without a key page), it is removed with
 * the keys that waited, too old to be pressed, and the next key opens it again.
 */
export class KeyRelay {
  #open: (ready: () => void) => KeyPage;
  #page: KeyPage | null = null;
  #ready = false;
  #waiting: Key[] = [];
  #timeout: ReturnType<typeof setTimeout> | undefined;

  constructor(open: (ready: () => void) => KeyPage) {
    this.#open = open;
  }

  send(key: Key): void {
    if (!this.#page) this.#start();
    if (this.#ready) this.#page?.post(key);
    else this.#waiting.push(key);
  }

  close(): void {
    clearTimeout(this.#timeout);
    this.#page?.remove();
    this.#page = null;
    this.#ready = false;
    this.#waiting = [];
  }

  #start(): void {
    const page = this.#open(() => {
      if (this.#page !== page) return;
      clearTimeout(this.#timeout);
      this.#ready = true;
      this.#waiting.splice(0).forEach((key) => page.post(key));
    });
    this.#page = page;
    this.#timeout = setTimeout(() => this.close(), READY_TIMEOUT_MS);
  }
}
