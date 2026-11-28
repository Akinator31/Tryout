// Whether a node's public_url matches how its gateway routes, as its agent
// reports it on /healthz (session_domain).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { NodeConfig } from "../../src/config/config.ts";
import { checkRouting, routingMismatch } from "../../src/nodes/routing.ts";

const node = (public_url: string): NodeConfig => ({ agent_url: "https://agent:7000", public_url, max_sessions: 4 });

test("a path URL fits a node that routes by path", () => {
  assert.equal(routingMismatch(node("https://try.example/s/{session}/"), { session_domain: "" }), undefined);
});

test("an agent that does not report session_domain routes by path", () => {
  assert.equal(routingMismatch(node("https://try.example/s/{session}/"), {}), undefined);
  assert.match(routingMismatch(node("https://{session}.sbx.example/"), {}) ?? "", /routes by path/);
});

test("a subdomain URL fits a node whose SESSION_DOMAIN is its host after {session}", () => {
  const report = { session_domain: "sbx.example" };
  assert.equal(routingMismatch(node("https://{session}.sbx.example/"), report), undefined);
  assert.equal(routingMismatch(node("http://{session}.SBX.example:8081/"), report), undefined);
  assert.equal(routingMismatch(node("https://{session}.sbx.example"), report), undefined);
  assert.equal(routingMismatch(node("https://{session}.sbx.example/?lang=fr"), report), undefined);
});

test("a subdomain node refuses a path URL or another domain", () => {
  const report = { session_domain: "sbx.example" };
  for (const url of ["https://sbx.example/s/{session}/", "https://{session}.other.example/", "https://x.{session}.sbx.example/", "https://{session}.sbx.example/s/{session}/"]) {
    assert.match(routingMismatch(node(url), report) ?? "", /SESSION_DOMAIN is sbx\.example/, url);
  }
});

test("a path node refuses a subdomain URL", () => {
  assert.match(routingMismatch(node("https://{session}.sbx.example/"), { session_domain: "" }) ?? "", /routes by path/);
});

test("checkRouting passes a fitting report through and rejects a mismatch", () => {
  const report = { ok: true, session_domain: "sbx.example" };
  assert.equal(checkRouting(node("https://{session}.sbx.example/"), report), report);
  assert.throws(() => checkRouting(node("https://sbx.example/s/{session}/"), report), /SESSION_DOMAIN/);
});
