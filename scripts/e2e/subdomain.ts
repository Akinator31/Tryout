// End-to-end check of a node that routes by subdomain (SESSION_DOMAIN), on the dev stack's
// "subdomain" profile: a ticket of a project on that node gets http://<id>.localhost:8081/,
// the gateway serves it at the root with the hardened headers and upgrades its WebSocket,
// and refuses everything else with a 404: /s/<id>/ on any host, unknown or deeper session
// hosts. /healthz answers on the node's own host and belongs to the session on a session
// host. Signed in, the admin API shows the node's routing, and the dry run refuses a path
// public_url for it. Requests go to the gateway's address with the session's Host header,
// so the test does not depend on how the machine resolves *.localhost.
// Usage: node scripts/e2e/subdomain.ts [control-plane-url] [admin-url] [gateway-address] [project] -- <command running the control plane's CLI>
//   defaults: http://localhost:3000 http://localhost:9090 127.0.0.1:8081 cli-hello-sub
//   default command: docker compose -f deploy/compose.dev.yaml exec -T control-plane node apps/control-plane/src/cli.ts
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { request } from "node:http";

const sep = process.argv.indexOf("--");
const args = sep >= 0 ? process.argv.slice(2, sep) : process.argv.slice(2);
const CP = args[0] ?? "http://localhost:3000";
const ADMIN = args[1] ?? "http://localhost:9090";
const [GATEWAY_HOST, GATEWAY_PORT] = (args[2] ?? "127.0.0.1:8081").split(":");
const PROJECT = args[3] ?? "cli-hello-sub";
const NODE = "local-sub";
const CLI =
  sep >= 0
    ? process.argv.slice(sep + 1)
    : ["docker", "compose", "-f", "deploy/compose.dev.yaml", "exec", "-T", "control-plane", "node", "apps/control-plane/src/cli.ts"];

const NAME = `e2e-${randomBytes(4).toString("hex")}`;
const PASSWORD = randomBytes(18).toString("base64url");

/** Fails the script with a message. */
function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the gateway answered: the status (101 for an upgrade) and the headers. */
interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
}

/** Sends a request to the gateway's address with the given Host header. */
function gateway(host: string, path: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: GATEWAY_HOST, port: GATEWAY_PORT, path, headers: { host, ...headers } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, headers: res.headers });
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode ?? 0, headers: res.headers });
    });
    req.on("error", reject);
    req.end();
  });
}

/** Polls the ticket until it is active or ended, for at most 90 s (the node's first health check included). */
async function waitForSession(ticket: string): Promise<{ state: string; url?: string }> {
  for (let i = 0; i < 180; i++) {
    const view = await (await fetch(`${CP}/api/tickets/${ticket}`)).json();
    if (view.state === "active" || view.state === "ended") return view;
    await sleep(500);
  }
  fail(`ticket ${ticket} did not start`);
}

/** The session's root page: served at /, with the gateway's hardened headers. */
async function checkPage(host: string): Promise<void> {
  const page = await gateway(host, "/");
  if (page.status !== 200) fail(`the session's page answered ${page.status}`);

  const csp = String(page.headers["content-security-policy"] ?? "");
  if (!csp.includes("frame-ancestors")) fail(`no frame-ancestors: ${csp}`);
  if (page.headers["referrer-policy"] !== "no-referrer") fail("Referrer-Policy is not no-referrer");
  if (page.headers["cache-control"] !== "no-store") fail("Cache-Control is not no-store");
  if (page.headers["set-cookie"]) fail("a cookie went through");
}

/** The key page: answered by the gateway itself, under a policy that runs its script only. */
async function checkKeyPage(host: string): Promise<void> {
  const page = await gateway(host, "/.tryout/keys");
  const csp = String(page.headers["content-security-policy"] ?? "");
  if (page.status !== 200) fail(`the key page answered ${page.status}`);
  if (!csp.startsWith("default-src 'none'; script-src 'sha256-") || !csp.includes("frame-ancestors")) fail(`key page policy: ${csp}`);
}

/** ttyd's WebSocket at the root of the session host upgrades through the gateway. */
async function checkWebSocket(host: string): Promise<void> {
  const ws = await gateway(host, "/ws", {
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-version": "13",
    "sec-websocket-key": randomBytes(16).toString("base64"),
    "sec-websocket-protocol": "tty",
  });
  if (ws.status !== 101) fail(`the WebSocket answered ${ws.status}`);
}

/** Everything that is not <id>.localhost, and /s/<id>/ anywhere, is a 404; /healthz is the node's or the session's. */
async function checkRefusals(id: string, port: string): Promise<void> {
  const other = "b".repeat(26);
  const refused: [string, string][] = [
    [`localhost:${port}`, `/s/${id}/`],
    [`${other}.localhost:${port}`, "/"],
    [`x.${id}.localhost:${port}`, "/"],
    [`${id}.example.org`, "/"],
  ];
  for (const [host, path] of refused) {
    const answer = await gateway(host, path);
    if (answer.status !== 404) fail(`${host}${path} answered ${answer.status}, not 404`);
  }

  const health = await gateway(`localhost:${port}`, "/healthz");
  if (health.status !== 204) fail(`/healthz on the node's host answered ${health.status}`);
  const shadowed = await gateway(`${id}.localhost:${port}`, "/healthz");
  if (shadowed.status === 204) fail("/healthz on a session host must reach the session, not the gateway");
}

/** Runs a CLI command, the password on its standard input. */
const cli = (...a: string[]) => execFileSync(CLI[0], [...CLI.slice(1), ...a], { input: `${PASSWORD}\n`, encoding: "utf8" });

/** A request from the admin's own page. */
const call = (path: string, method = "GET", cookie = "", body?: unknown) =>
  fetch(ADMIN + path, {
    method,
    headers: { origin: ADMIN, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** Signed in: the node reports its session domain, and the dry run refuses a path public_url for it. */
async function checkAdmin(): Promise<void> {
  cli("create-user", NAME);
  try {
    const login = await call("/admin/api/login", "POST", "", { name: NAME, password: PASSWORD });
    if (login.status !== 200) fail(`login answered ${login.status}`);
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? fail("no cookie");

    const { nodes } = await (await call("/admin/api/nodes", "GET", cookie)).json();
    const node = nodes.find((n: { name: string }) => n.name === NODE);
    if (!node?.up || node.agent?.session_domain !== "localhost") fail(`node ${NODE}: ${JSON.stringify(node)}`);

    const { document } = await (await call("/admin/api/settings", "GET", cookie)).json();
    const pathUrl = { ...document, nodes: { ...document.nodes, [NODE]: { ...document.nodes[NODE], public_url: "http://localhost:8081/s/{session}/" } } };
    const res = await call("/admin/api/config/validate", "POST", cookie, { document: pathUrl });
    const body = await res.json();
    const refused = res.status === 422 && body.problems?.some((p: string) => p.startsWith(`node ${NODE}: the node's SESSION_DOMAIN is localhost`));
    if (!refused) fail(`a path public_url was not refused: ${res.status} ${JSON.stringify(body)}`);
  } finally {
    cli("delete-user", NAME);
  }
}

const { ticket } = await (await fetch(`${CP}/api/projects/${PROJECT}/tickets`, { method: "POST" })).json();
try {
  const view = await waitForSession(ticket);
  if (view.state !== "active" || !view.url) fail(`session failed: ${JSON.stringify(view)}`);

  const url = new URL(view.url);
  const id = url.hostname.split(".")[0];
  if (!/^[a-z0-9]{26}$/.test(id) || url.hostname !== `${id}.localhost` || url.pathname !== "/") fail(`unexpected session URL ${view.url}`);

  await checkPage(url.host);
  await checkKeyPage(url.host);
  await checkWebSocket(url.host);
  await checkRefusals(id, url.port);
  await checkAdmin();
} finally {
  await fetch(`${CP}/api/tickets/${ticket}/release`, { method: "POST" });
}

console.log("OK: the session is served at the root of its own host, with the hardened headers and its WebSocket; other hosts and /s/ paths are 404; /healthz is the node's or the session's; the admin shows the routing and refuses a path public_url");
