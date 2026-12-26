"use strict";

// Presses keys in the session shown next to this page.
//
// The embed page frames both: the session, and this page, which the gateway serves on the
// origin of the session. It relays the keys a portfolio sends (the pad it draws on a phone,
// say) as { code, down }, and only this page can press them: the embed page is on another
// origin. The session sees the same events as with a keyboard.

/** The keys that can be pressed, by `KeyboardEvent.code`, on a US keyboard. */
const KEYS = new Map([
  ["ArrowLeft", { key: "ArrowLeft", keyCode: 37 }],
  ["ArrowUp", { key: "ArrowUp", keyCode: 38 }],
  ["ArrowRight", { key: "ArrowRight", keyCode: 39 }],
  ["ArrowDown", { key: "ArrowDown", keyCode: 40 }],
  ["Space", { key: " ", keyCode: 32 }],
  ["Enter", { key: "Enter", keyCode: 13 }],
  ["Escape", { key: "Escape", keyCode: 27 }],
  ["Tab", { key: "Tab", keyCode: 9 }],
  ["Backspace", { key: "Backspace", keyCode: 8 }],
  ["ShiftLeft", { key: "Shift", keyCode: 16, location: 1 }],
]);
for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  KEYS.set(`Key${letter}`, { key: letter.toLowerCase(), shifted: letter, keyCode: letter.charCodeAt(0) });
}
for (const digit of "0123456789") {
  KEYS.set(`Digit${digit}`, { key: digit, keyCode: digit.charCodeAt(0) });
}

const held = new Set();

/** The window of the session: the only other frame of the embed page on this origin. */
function sessionWindow() {
  for (let i = 0; i < parent.frames.length; i++) {
    const frame = parent.frames[i];
    if (frame === self) continue;
    try {
      if (frame.document) return frame;
    } catch {
      // Another origin: not the session.
    }
  }
  return null;
}

/**
 * Where the visitor would type: the focused element. Safari lets no frame take the focus by
 * itself, so a terminal nobody has touched yet still needs its own input field to be found.
 */
function typingTarget(document) {
  const focused = document.activeElement;
  if (focused && focused !== document.body) return focused;
  return document.querySelector(".xterm-helper-textarea") ?? document.documentElement;
}

/** Presses or releases a key in the session. */
function press(code, down) {
  const key = KEYS.get(code);
  if (!key || down === held.has(code)) return;
  if (down) held.add(code);
  else held.delete(code);

  const session = sessionWindow();
  if (!session) return;
  const shiftKey = held.has("ShiftLeft");
  const init = {
    code,
    key: (shiftKey && key.shifted) || key.key,
    keyCode: key.keyCode,
    location: key.location ?? 0,
    shiftKey,
    bubbles: true,
    cancelable: true,
    composed: true,
    view: session,
  };
  const target = typingTarget(session.document);
  const send = (type, more) => target.dispatchEvent(new session.KeyboardEvent(type, { ...init, ...more }));

  if (!down) return void send("keyup");
  // A terminal reads the characters from `keypress`, which follows a `keydown` nothing cancelled.
  const character = init.key.length === 1 ? init.key.charCodeAt(0) : code === "Enter" ? 13 : 0;
  if (send("keydown") && character) send("keypress", { keyCode: character, charCode: character });
}

addEventListener("message", (event) => {
  // The gateway's frame-ancestors decides who the parent can be.
  if (parent === self || event.source !== parent) return;
  const { code, down } = event.data ?? {};
  if (typeof code === "string" && typeof down === "boolean") press(code, down);
});
