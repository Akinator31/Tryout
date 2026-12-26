// Keys sent by the page that frames the embed, for a visitor without a keyboard: a portfolio
// may draw a pad on a phone. The session is on another origin, where this page cannot press
// anything, so a small page of the node does it (see the gateway's keys.js). No DOM here.

/** A key pressed or released, named by `KeyboardEvent.code`. */
export interface Key {
  code: string;
  down: boolean;
}

/** Reads `{ tryout: "key", code, down }`; null for anything else a parent may post. */
export function parseKeyMessage(data: unknown): Key | null {
  if (typeof data !== "object" || data === null) return null;
  const { tryout, code, down } = data as Record<string, unknown>;
  if (tryout !== "key" || typeof code !== "string" || typeof down !== "boolean") return null;

  return { code, down };
}

/** The address of the node's key page for a session. */
export function keysUrl(sessionUrl: string): string {
  return new URL(".tryout/keys", sessionUrl.endsWith("/") ? sessionUrl : `${sessionUrl}/`).href;
}
