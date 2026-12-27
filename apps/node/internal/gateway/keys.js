"use strict";

// Presses keys in the session shown next to this page.
//
// The embed page frames both: the session, and this page, which the gateway serves on the
// origin of the session. It relays the keys a portfolio sends (the pad it draws on a phone,
// say) as { code, down }, and only this page can press them: the embed page is on another
// origin. The events carry what a keyboard would send, but a browser does not trust them: they
// reach the listeners of a terminal or a streamed desktop, and type nothing in a plain text field.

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
for (const [digit, shifted] of [...")!@#$%^&*("].entries()) {
  KEYS.set(`Digit${digit}`, { key: String(digit), shifted, keyCode: 48 + digit });
}

/** A held key repeats, as on a keyboard: after this delay, then at this interval, in ms. */
const REPEAT_DELAY = 500;
const REPEAT_INTERVAL = 40;

const held = new Set();
/** The key that repeats, the last one pressed, and its timer. */
let repeating = "";
let repeatTimer = 0;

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

/** Sends a key to the session as it stands: pressed, pressed again by the repeat, or released. */
function sendKey(session, code, type, repeat = false) {
  const { key, shifted, keyCode, location = 0 } = KEYS.get(code);
  const shiftKey = held.has("ShiftLeft");
  const typed = (shiftKey && shifted) || key;
  const init = {
    code,
    key: typed,
    keyCode,
    location,
    shiftKey,
    repeat,
    bubbles: true,
    cancelable: true,
    composed: true,
    view: session,
  };
  const target = typingTarget(session.document);
  const send = (type, more) => target.dispatchEvent(new session.KeyboardEvent(type, { ...init, ...more }));

  const accepted = send(type);
  // A terminal reads the characters from `keypress`, which follows a `keydown` nothing cancelled.
  const character = typed.length === 1 ? typed.charCodeAt(0) : code === "Enter" ? 13 : 0;
  if (type === "keydown" && accepted && character) send("keypress", { keyCode: character, charCode: character });
}

function stopRepeat() {
  clearTimeout(repeatTimer);
  repeating = "";
}

/** Presses the held key again and again, until it is released or another one is pressed. */
function repeat(delay) {
  repeatTimer = setTimeout(() => {
    const session = sessionWindow();
    if (!session) return stopRepeat();
    sendKey(session, repeating, "keydown", true);
    repeat(REPEAT_INTERVAL);
  }, delay);
}

/** Presses or releases a key in the session. */
function press(code, down) {
  if (!KEYS.has(code) || down === held.has(code)) return;
  const session = sessionWindow();
  if (!down) {
    held.delete(code);
    if (repeating === code) stopRepeat();
    if (session) sendKey(session, code, "keyup");
    return;
  }

  // Not held before the session is there to see it, so that the key can be pressed again.
  if (!session) return;
  held.add(code);
  sendKey(session, code, "keydown");
  if (code === "ShiftLeft") return;
  stopRepeat();
  repeating = code;
  repeat(REPEAT_DELAY);
}

if (parent !== self) {
  addEventListener("message", (event) => {
    // The gateway's frame-ancestors decides who the parent can be.
    if (event.source !== parent) return;
    const { code, down } = event.data ?? {};
    if (typeof code === "string" && typeof down === "boolean") press(code, down);
  });
  parent.postMessage({ tryout: "keys-ready" }, "*");
}
