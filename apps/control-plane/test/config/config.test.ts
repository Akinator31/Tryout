// Configuration loading: the schema copy, the shipped example
// files, every pass of parseConfig and its error locations, client_ip and
// limits, agent_tls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkSettings,
  ConfigError,
  DEFAULT_ACTIVITY,
  DEFAULT_LIMITS,
  frameAncestors,
  loadConfig,
  parseConfig,
  parseDuration,
  queueConfig,
  schema,
  validateSessionRequest,
} from "../../src/config/config.ts";
import { makePki, TEST_DAYS } from "../support/pki.ts";

const root = new URL("../../../../", import.meta.url);
const env = { NODE_NAME: "n1.example" };

// agent_tls paths in `base` are relative to pki.dir.
const pki = makePki();
pki.leaf("cp", { usage: "clientAuth" });
pki.leaf("srv", { usage: "serverAuth", san: ["DNS:n1.example"] });
const opts = { env, baseDir: pki.dir };

const base = `
embed_frame_ancestors: [https://portfolio.example.org]
nodes:
  n1:
    agent_url: https://10.0.0.1:7000
    server_name: \${NODE_NAME}
    public_url: https://sbx.example.org/s/{session}/
    max_sessions: 4
projects:
  cli:
    node: n1
    image: ghcr.io/me/cli:1
    kind: terminal
    port: 7681
    max_sessions: 2
    max_age: 15m
    ttyd: image
agent_tls:
  ca: ca.crt
  cert: cp.crt
  key: cp.key
`;

/** Asserts that `text` is refused; returns the problems reported. */
function problems(text: string, e: NodeJS.ProcessEnv = env, now = new Date()): string[] {
  try {
    parseConfig(text, { env: e, baseDir: pki.dir, now });
  } catch (err) {
    assert.ok(err instanceof ConfigError, String(err));
    return err.problems;
  }
  assert.fail("configuration was accepted");
}

test("the schema copy shipped with the control plane is in sync", () => {
  assert.equal(
    readFileSync(new URL("apps/control-plane/src/config/tryout.schema.json", root), "utf8"),
    readFileSync(new URL("schema/tryout.schema.json", root), "utf8"),
  );
});

/**
 * Copies a configuration file of the repository into a temporary directory,
 * with the test PKI in pki/ next to it (the layout of the compose files), and
 * returns the copy's path.
 */
function stageConfig(file: string, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, "pki"));
  copyFileSync(new URL(file, root), join(dir, "tryout.yaml"));
  copyFileSync(pki.caFile, join(dir, "pki/ca.crt"));
  copyFileSync(join(pki.dir, "cp.crt"), join(dir, "pki/tls.crt"));
  copyFileSync(join(pki.dir, "cp.key"), join(dir, "pki/tls.key"));
  return join(dir, "tryout.yaml");
}

test("the dev configuration is valid", () => {
  const env = { ADMIN_METRICS_TOKEN: "dev-metrics-token-0123456789abcdef" };
  const { config, warnings } = loadConfig(stageConfig("deploy/tryout.dev.yaml", "tryout-dev-"), env);
  assert.equal(config.projects["cli-hello"].max_age_s, 600);
  assert.equal(config.agent_tls.ca, pki.ca);
  assert.deepEqual(warnings, []);
});

test("the production example configuration is valid", () => {
  const { config, warnings } = loadConfig(stageConfig("deploy/control-plane/tryout.yaml", "tryout-prod-"), {});
  assert.equal(config.projects["cli-hello"].node, "cli");
  assert.deepEqual(warnings, []);
});

test("shared session request fixtures: ajv agrees with the agent", () => {
  for (const want of ["valid", "invalid"]) {
    const dir = new URL(`schema/testdata/session_request/${want}/`, root);
    const files = readdirSync(dir);
    assert.ok(files.length > 0);

    for (const f of files) {
      const ok = validateSessionRequest(JSON.parse(readFileSync(new URL(f, dir), "utf8")));
      assert.equal(ok, want === "valid", `${want}/${f}: ${JSON.stringify(validateSessionRequest.errors)}`);
    }
  }
});

test("defaults and derived values", () => {
  const { config } = parseConfig(base, opts);
  assert.deepEqual(config.listen, { host: "", port: 3000 });
  assert.equal(config.projects.cli.max_age_s, 900);
  assert.equal(frameAncestors(config), "'self' https://portfolio.example.org");
  assert.deepEqual(config.client_ip, { trusted_proxies: [] });
  assert.deepEqual(config.limits, {
    live_tickets_per_ip: 4,
    new_tickets_per_ip: { max: 10, per: "1m", per_s: 60 },
    streams_per_ip: 8,
  });
  assert.deepEqual(queueConfig(config).limits, {
    liveTicketsPerClient: 4,
    newTicketsPerClient: { max: 10, windowMs: 60_000 },
  });
});

// ---------- client_ip and limits ----------

test("client_ip and limits can be set, and 0 disables a limit", () => {
  const { config } = parseConfig(
    `${base}
client_ip:
  trusted_proxies: [10.0.0.0/8, "fd00::/8", 192.0.2.1]
  header: CF-Connecting-IP
limits:
  live_tickets_per_ip: 0
  new_tickets_per_ip: { max: 30, per: 5m }
`,
    opts,
  );
  assert.deepEqual(config.client_ip, { trusted_proxies: ["10.0.0.0/8", "fd00::/8", "192.0.2.1"], header: "CF-Connecting-IP" });
  assert.deepEqual(config.limits, {
    live_tickets_per_ip: 0,
    new_tickets_per_ip: { max: 30, per: "5m", per_s: 300 },
    streams_per_ip: 8,
  });
});

test("the schema's default annotations match the limits applied", () => {
  const props = schema.$defs.settings.properties.limits.properties;
  const defaults = Object.entries(props).map(([k, p]) => [k, (p as { default: unknown }).default]);
  assert.deepEqual(Object.fromEntries(defaults), DEFAULT_LIMITS);
});

test("the activity retention defaults to the schema's annotation and can be set to 0", () => {
  const retention = (document: Record<string, unknown>) => checkSettings(document).settings.activity.retention_days;
  const annotation = schema.$defs.settings.properties.activity.properties.retention_days.default;

  assert.deepEqual(DEFAULT_ACTIVITY, { retention_days: annotation });
  assert.equal(retention({}), 395);
  assert.equal(retention({ activity: { retention_days: 0 } }), 0);
  assert.throws(() => checkSettings({ activity: { retention_days: -1 } }), ConfigError);
  assert.throws(() => checkSettings({ activity: { retention_days: 1.5 } }), ConfigError);
});

test("trusted proxies must be IP addresses or CIDR blocks", () => {
  const bad = (cidr: string) => problems(`${base}
client_ip:
  trusted_proxies: ["${cidr}"]
`);

  for (const c of ["10.0.0.0/33", "fd00::/129", "10.0.0.300/8", "10.0.0/8", "::g/64"]) {
    assert.match(bad(c)[0] ?? "", /^\/client_ip\/trusted_proxies\/0 \(line \d+\): /, c);
  }
  assert.match(bad("10.0.0.0/33")[0], /must be an IP address or a CIDR block/);
});

test("the new-ticket window is between 1 second and 5 minutes", () => {
  const per = (d: string) => problems(`${base}
limits:
  new_tickets_per_ip: { max: 5, per: ${d} }
`);
  assert.match(per("6m")[0], /^\/limits\/new_tickets_per_ip\/per \(line \d+\): must be greater than zero and at most 5m/);
  assert.equal(per("0s").length, 1);

  const negative = problems(`${base}
limits:
  streams_per_ip: -1
`);
  assert.match(negative[0], /^\/limits\/streams_per_ip/);
});

test("public_url is an origin, and the admin preview is on unless turned off", () => {
  const none = parseConfig(base, opts).config;
  assert.equal(none.public_url, undefined);
  assert.equal(none.admin_preview, true);

  const set = parseConfig(`public_url: "https://Tryout.Example.org:443"\nadmin_preview: false\n${base}`, opts).config;
  assert.equal(set.public_url, "https://tryout.example.org");
  assert.equal(set.admin_preview, false);
  assert.equal(parseConfig(`public_url: "http://[::1]:3000"\n${base}`, opts).config.public_url, "http://[::1]:3000");

  for (const bad of ["https://tryout.example.org/", "https://tryout.example.org/embed", "tryout.example.org", "ftp://tryout.example.org"]) {
    assert.match(problems(`public_url: "${bad}"\n${base}`)[0], /^\/public_url \(line 1\)/, bad);
  }
  assert.match(problems(`public_url: "https://tryout.example.org:99999"\n${base}`)[0], /^\/public_url \(line 1\): must be scheme/);
});

test("admin_listen is off unless set, and warns when /metrics is open beyond loopback", () => {
  assert.equal(parseConfig(base, opts).config.admin_listen, undefined);

  const own = parseConfig(`admin_listen: "127.0.0.1:9090"\n${base}`, opts);
  assert.deepEqual(own.config.admin_listen, { host: "127.0.0.1", port: 9090 });
  assert.deepEqual(own.warnings, []);
  assert.deepEqual(parseConfig(`admin_listen: "[::1]:9090"\n${base}`, opts).warnings, []);
  assert.deepEqual(parseConfig(`admin_listen: "localhost:9090"\n${base}`, opts).warnings, []);

  for (const open of [`listen: ":3000"\nadmin_listen: ":3000"`, `admin_listen: "10.0.0.5:9090"`]) {
    assert.match(parseConfig(`${open}\n${base}`, opts).warnings.join("\n"), /\/metrics is open to anyone who reaches admin_listen/);
  }

  const env = { ...opts.env, METRICS_TOKEN: "s3cret-token-of-32-characters-xx" };
  const token = parseConfig(`admin_listen: ":9090"\nadmin_metrics_token: "\${METRICS_TOKEN}"\n${base}`, { ...opts, env });
  assert.equal(token.config.admin_metrics_token, "s3cret-token-of-32-characters-xx");
  assert.deepEqual(token.warnings, []);
  assert.match(problems(`admin_metrics_token: short\n${base}`)[0], /^\/admin_metrics_token \(line 1\)/);

  assert.match(problems(`admin_listen: ":0"\n${base}`)[0], /^\/admin_listen \(line 1\): must be \[host\]:port/);
  assert.match(
    problems(`listen: ":3000"\nadmin_listen: "127.0.0.1:3000"\n${base}`)[0],
    /^\/admin_listen \(line 2\): uses the port of listen with another host/,
  );
});

test("listen accepts a host", () => {
  assert.deepEqual(parseConfig(`listen: "127.0.0.1:8000"\n${base}`, opts).config.listen, { host: "127.0.0.1", port: 8000 });
  assert.deepEqual(parseConfig(`listen: "[::1]:8000"\n${base}`, opts).config.listen, { host: "::1", port: 8000 });
  assert.match(problems(`listen: ":70000"\n${base}`)[0], /^\/listen \(line 1\): must be \[host\]:port/);
  assert.match(problems(`listen: "[::1:80"\n${base}`)[0], /^\/listen \(line 1\): must match pattern/);
});

test("durations", () => {
  assert.equal(parseDuration("1h30m"), 5400);
  assert.equal(parseDuration("90s"), 90);

  assert.match(problems(base.replace("15m", "0s"))[0], /\/projects\/cli\/max_age \(line \d+\): must be greater than zero and at most 24h/);
  assert.equal(problems(base.replace("15m", "25h")).length, 1);
  parseConfig(base.replace("15m", "24h"), opts);
  assert.match(problems(base.replace("15m", "15 minutes"))[0], /\/projects\/cli\/max_age .*must match pattern/);
});

test("an unset environment variable is an error, with its location", () => {
  const p = problems(base, {});
  assert.deepEqual(p, ["/nodes/n1/server_name (line 6): environment variable NODE_NAME is not set"]);
});

test("interpolation applies to values only and cannot inject structure", () => {
  const { config } = parseConfig(base.replace("ghcr.io/me/cli:1", "ghcr.io/me/cli:${TAG}"), {
    ...opts,
    env: { ...env, TAG: "2" },
  });
  assert.equal(config.projects.cli.image, "ghcr.io/me/cli:2");

  const injected = problems(base.replace("ghcr.io/me/cli:1", "${IMG}"), { ...env, IMG: "x\nprivileged: true" });
  assert.match(injected[0], /\/projects\/cli\/image .*must match pattern/);
});

test("unknown keys are rejected, at any depth, with their line", () => {
  assert.deepEqual(problems(base.replace("    max_age: 15m", "    max_age: 15m\n    privileged: true")), [
    "/projects/cli/privileged (line 17): unknown field",
  ]);
  assert.deepEqual(problems(`listen_port: 3000\n${base}`), ["/listen_port (line 1): unknown field"]);
  assert.match(problems(base.replace("max_sessions: 4", "max_sessions: 4\n    token: x"))[0], /^\/nodes\/n1\/token \(line \d+\): unknown field$/);
});

test("a field error is not doubled by an unknown-field report", () => {
  assert.deepEqual(problems(base.replace("kind: terminal", "kind: vm")), [
    "/projects/cli/kind (line 13): must be equal to one of the allowed values: terminal, desktop",
  ]);
});

test("reserved environment variables are refused", () => {
  const withEnv = base.replace("    max_age: 15m", "    max_age: 15m\n    env:\n      SUBFOLDER: /\n      TRYOUT_X: y\n      OK: z");
  const p = problems(withEnv);
  assert.deepEqual(p, [
    "/projects/cli/env/SUBFOLDER (line 18): this name is reserved",
    "/projects/cli/env/TRYOUT_X (line 19): this name is reserved",
  ]);
});

test("a terminal runs in the agent's ttyd by default: no port, an optional command", () => {
  const agentTtyd = base.replace("    port: 7681\n", "").replace("    ttyd: image\n", "");
  const cfg = parseConfig(agentTtyd.replace("max_age: 15m", "max_age: 15m\n    command: [python3, -q]"), opts).config;
  assert.equal(cfg.projects.cli.port, undefined);
  assert.deepEqual(cfg.projects.cli.command, ["python3", "-q"]);

  assert.deepEqual(problems(base.replace("ttyd: image", "ttyd: agent")), ["/projects/cli/port (line 14): not allowed here"]);
  assert.deepEqual(problems(agentTtyd.replace("max_age: 15m", "max_age: 15m\n    strip_prefix: true")), [
    "/projects/cli/strip_prefix (line 16): not allowed here",
  ]);
});

test("a terminal with a port and no ttyd serves its own page, as before ttyd existed", () => {
  const v02 = base.replace("    ttyd: image\n", "");
  assert.equal(parseConfig(v02, opts).config.projects.cli.port, 7681);
  assert.deepEqual(problems(v02.replace("max_age: 15m", "max_age: 15m\n    command: [sh]")), [
    "/projects/cli/command (line 17): not allowed here",
  ]);
});

test("a terminal that serves its own page needs a port and runs the image as it is", () => {
  assert.deepEqual(problems(base.replace("    port: 7681\n", "")), ["/projects/cli (line 11): must have required property 'port'"]);
  assert.deepEqual(problems(base.replace("ttyd: image", "ttyd: image\n    command: [sh]")), [
    "/projects/cli/command (line 18): not allowed here",
  ]);
  assert.deepEqual(problems(base.replace("kind: terminal", "kind: desktop")), ["/projects/cli/ttyd (line 17): not allowed here"]);
});

test("all problems are reported at once, across every pass", () => {
  const threeMistakes = base
    .replace("port: 7681", "port: 0")
    .replace("node: n1", "node: nope")
    .replace("https://portfolio", "portfolio");
  const p = problems(threeMistakes);
  assert.equal(p.length, 3, p.join("\n"));
  assert.ok(p.some((l) => l.startsWith("/projects/cli/port (line 14)")));
  assert.ok(p.some((l) => l.startsWith("/embed_frame_ancestors/0 (line 2)")));
  assert.ok(p.some((l) => l === '/projects/cli/node (line 11): unknown node "nope"'));
});

test("an unset variable does not hide the other problems, nor cause duplicates", () => {
  const p = problems(base.replace("port: 7681", "port: 0"), {});
  assert.deepEqual(p, [
    "/nodes/n1/server_name (line 6): environment variable NODE_NAME is not set",
    "/projects/cli/port (line 14): must be >= 1",
  ]);
});

test("an unknown field is reported beside a sibling's error", () => {
  const p = problems(base.replace("port: 7681", "port: 0").replace("    max_age: 15m", "    max_age: 15m\n    bogus: 1"));
  assert.deepEqual(p, ["/projects/cli/port (line 14): must be >= 1", "/projects/cli/bogus (line 17): unknown field"]);
});

test("an error in one project does not hide an unknown field in a project with a longer name", () => {
  const cli = base.slice(base.indexOf("  cli:"), base.indexOf("agent_tls:"));
  const two = base.replace("agent_tls:", cli.replace("  cli:", "  cli2:") + "agent_tls:");
  const bogusInCli = two.replace("max_age: 15m", "max_age: 15m\n    bogus: 1");
  const badPortInCli2 = bogusInCli.replace(/port: 7681(?![\s\S]*port: 7681)/, "port: 0");

  const p = problems(badPortInCli2);
  assert.ok(p.includes("/projects/cli/bogus (line 17): unknown field"), p.join("\n"));
  assert.ok(p.some((l) => l.startsWith("/projects/cli2/port")), p.join("\n"));
});

test("semantic checks run once the schema passes", () => {
  assert.deepEqual(problems(base.replace("node: n1", "node: nope")), ['/projects/cli/node (line 11): unknown node "nope"']);
});

test("URL templates must contain {session}", () => {
  assert.match(problems(base.replace("/s/{session}/", "/s/"))[0], /^\/nodes\/n1\/public_url/);
});

test("overbooking a node is a warning, not an error", () => {
  const { warnings } = parseConfig(base.replace("max_sessions: 2", "max_sessions: 9"), opts);
  assert.deepEqual(warnings, ["node n1: its projects allow 9 sessions, the node caps them at 4"]);
});

test("{session} deeper than the first host label is a warning, since the embed CSP must widen", () => {
  const url = (u: string) => parseConfig(base.replace("https://sbx.example.org/s/{session}/", u), opts).warnings;

  assert.deepEqual(url("https://{session}.sbx.example.org/"), []);
  assert.match(url("https://sbx.{session}.example.org/")[0], /^node n1: put \{session\} in the path or the first label/);
});

test("YAML syntax errors carry a line", () => {
  assert.match(problems("nodes: [\n")[0], /^line \d+: /);
});

test("frame ancestors must be origins", () => {
  for (const bad of ["'unsafe-inline'", "https://x.org/path", "*", "https://x.org; script-src *"]) {
    assert.ok(problems(base.replace("https://portfolio.example.org", JSON.stringify(bad))).length > 0, bad);
  }
  parseConfig(base.replace("https://portfolio.example.org", "https://*.example.org"), opts);
});

// ---------- agent_tls ----------

test("agent_tls is required and agent_url must be https", () => {
  assert.deepEqual(problems(base.slice(0, base.indexOf("agent_tls:"))), ["/: must have required property 'agent_tls'"]);
  assert.match(problems(base.replace("https://10.0.0.1:7000", "http://10.0.0.1:7000"))[0], /^\/nodes\/n1\/agent_url \(line 5\): must match pattern/);
  assert.match(problems(base.replace("max_sessions: 4", "max_sessions: 4\n    agent_token: x"))[0], /^\/nodes\/n1\/agent_token \(line \d+\): unknown field$/);
});

test("agent_tls paths are relative to the configuration file and loaded as PEM", () => {
  const { config } = parseConfig(base, opts);
  assert.equal(config.agent_tls.ca, pki.ca);
  assert.match(config.agent_tls.cert, /BEGIN CERTIFICATE/);
  assert.match(config.agent_tls.key, /PRIVATE KEY/);

  const abs = base
    .replace("ca: ca.crt", `ca: ${JSON.stringify(pki.caFile)}`)
    .replace("cert: cp.crt", `cert: ${JSON.stringify(join(pki.dir, "cp.crt"))}`)
    .replace("key: cp.key", `key: ${JSON.stringify(join(pki.dir, "cp.key"))}`);
  assert.equal(parseConfig(abs, { env, baseDir: "/nonexistent" }).config.agent_tls.ca, pki.ca);
});

test("unreadable or invalid agent_tls files are reported with their path", () => {
  const p = problems(base.replace("cert: cp.crt", "cert: nope.crt").replace("ca: ca.crt", "ca: cp.key"));
  assert.equal(p.length, 2, p.join("\n"));
  assert.ok(p.includes(`/agent_tls/cert (line 20): cannot read ${join(pki.dir, "nope.crt")}: ENOENT`), p.join("\n"));
  assert.ok(p.includes("/agent_tls/ca (line 19): not a PEM certificate"), p.join("\n"));
});

test("agent_tls: the certificate must be a client certificate matching its key, and the CA a CA", () => {
  assert.deepEqual(problems(base.replace("cert: cp.crt", "cert: srv.crt")), [
    "/agent_tls/cert (line 20): the certificate does not allow client authentication (extended key usage clientAuth)",
    "/agent_tls/key (line 21): the key does not match agent_tls.cert",
  ]);
  assert.deepEqual(problems(base.replace("ca: ca.crt", "ca: cp.crt")), ["/agent_tls/ca (line 19): not a CA certificate"]);
});

test("agent_tls: expiry is an error, its approach a warning", () => {
  const day = 24 * 3600 * 1000;
  const soon = new Date(Date.now() + (TEST_DAYS - 10) * day);
  const expired = new Date(Date.now() + (TEST_DAYS + 1) * day);

  const { warnings } = parseConfig(base, { ...opts, now: soon });
  assert.equal(warnings.length, 2, warnings.join("\n")); // CA and client certificate
  assert.match(warnings[0], /^agent_tls\.ca: the certificate expires on .* \(in 9 days\)$/);

  const p = problems(base, env, expired);
  assert.equal(p.length, 2, p.join("\n"));
  assert.match(p[0], /^\/agent_tls\/ca \(line 19\): the certificate expired on /);
});

test("server_name must be a DNS name", () => {
  assert.deepEqual(problems(base, { NODE_NAME: "10.0.0.1" }), [
    "/nodes/n1/server_name (line 6): must be a DNS name: to reach a node by IP address, put the address in the agent's certificate and leave server_name out",
  ]);
  assert.match(problems(base, { NODE_NAME: "bad_name" })[0], /^\/nodes\/n1\/server_name \(line 6\): must match pattern/);
});

test("probe_address is host:port with a valid port", () => {
  const withAddress = (a: string) => base.replace("    max_sessions: 4\n", `    max_sessions: 4\n    probe_address: "${a}"\n`);
  assert.doesNotThrow(() => parseConfig(withAddress("gateway-sub:8080"), opts));
  assert.doesNotThrow(() => parseConfig(withAddress("[fd00::1]:8080"), opts));
  assert.deepEqual(problems(withAddress("gateway:70000")), ["/nodes/n1/probe_address (line 9): the port must be between 1 and 65535"]);
  assert.match(problems(withAddress("http://gateway:8080"))[0], /^\/nodes\/n1\/probe_address \(line 9\): must match pattern/);
});

// ---------- theme and project titles ----------

/** `base` with a theme block; logo files are written next to the PKI, the configuration's directory. */
const themed = (theme: string) => `${base}theme:\n${theme}`;

/** Writes a logo file in the configuration's directory. */
function logoFile(name: string, body: Buffer | string): string {
  writeFileSync(join(pki.dir, name), body);
  return name;
}

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(32)]);

test("no theme: the default look, and titles default to the project's key", () => {
  const { config } = parseConfig(base, opts);
  assert.deepEqual(config.theme, {});
  assert.equal(config.projects.cli.title, "cli");
});

test("a project title is shown as written, within 40 printable characters", () => {
  const titled = base.replace("    node: n1\n    image", "    title: Hello CLI\n    node: n1\n    image");
  assert.equal(parseConfig(titled, opts).config.projects.cli.title, "Hello CLI");

  assert.match(problems(titled.replace("Hello CLI", "x".repeat(41)))[0], /\/projects\/cli\/title .*must NOT have more than 40/);
  assert.match(problems(titled.replace("Hello CLI", '"a\\tb"'))[0], /\/projects\/cli\/title .*must match pattern/);
});

test("theme.accent derives the brand tokens", () => {
  const { config } = parseConfig(themed('  accent: "#4C9AFF"\n'), opts);
  assert.deepEqual(config.theme.accent, { solid: "#4c9aff", fg: "#82b8ff", contrast: "#000000" });
});

test("theme.accent must be #rrggbb and readable on the card", () => {
  assert.match(problems(themed("  accent: blue\n"))[0], /^\/theme\/accent \(line \d+\): must match pattern/);
  assert.deepEqual(problems(themed('  accent: "#5a2d82"\n')), [
    "/theme/accent (line 23): contrast 1.9:1 on the card (#141414) is below 3:1; choose a lighter colour",
  ]);
});

test("theme.logo is read relative to the configuration, its format found from its content", () => {
  const svg = logoFile("logo.png", '<?xml version="1.0"?>\n<!-- me -->\n<svg xmlns="http://www.w3.org/2000/svg"/>');
  const logo = parseConfig(themed(`  logo: { file: ${svg}, alt: Jane Doe }\n`), opts).config.theme.logo!;
  assert.equal(logo.type, "image/svg+xml");
  assert.equal(logo.ext, "svg");
  assert.equal(logo.alt, "Jane Doe");

  const png = logoFile("logo-png", PNG);
  assert.equal(parseConfig(themed(`  logo: { file: ${png}, alt: Me }\n`), opts).config.theme.logo!.type, "image/png");
});

test("theme.logo: missing, oversized, not an image, or without alt text", () => {
  const page = logoFile("page.svg", "<html><script>alert(1)</script></html>");
  const big = logoFile("big.png", Buffer.concat([PNG, Buffer.alloc(64 * 1024)]));

  assert.match(problems(themed("  logo: { file: nope.svg, alt: Me }\n"))[0], /^\/theme\/logo\/file \(line 23\): cannot read .*nope\.svg$/);
  assert.match(problems(themed(`  logo: { file: ${page}, alt: Me }\n`))[0], /page\.svg is not an SVG, PNG or WebP image$/);
  assert.match(problems(themed(`  logo: { file: ${big}, alt: Me }\n`))[0], /big\.png is larger than 64 KB$/);
  assert.match(problems(themed(`  logo: { file: ${page} }\n`))[0], /^\/theme\/logo \(line 23\): must have required property 'alt'$/);
});

// ---------- settings: seeding the database, stored revisions ----------

const bootstrapOnly = `
agent_tls:
  ca: ca.crt
  cert: cp.crt
  key: cp.key
`;

/** Asserts that a stored document is refused; returns the problems reported. */
function documentProblems(document: unknown, assets = new Map<string, Buffer>()): string[] {
  try {
    checkSettings(document, { assets });
  } catch (err) {
    assert.ok(err instanceof ConfigError, String(err));
    return err.problems;
  }
  assert.fail("document was accepted");
}

test("a file without settings starts with none and seeds nothing", () => {
  const { config, seed } = parseConfig(bootstrapOnly, opts);
  assert.deepEqual(config.nodes, {});
  assert.deepEqual(config.projects, {});
  assert.deepEqual(config.embed_frame_ancestors, []);
  assert.equal(config.limits.live_tickets_per_ip, 4);
  assert.equal(seed, null);
});

test("a file's settings seed the database: its settings sections only, interpolated", () => {
  const { seed } = parseConfig(base, opts);
  assert.deepEqual(Object.keys(seed!.document).sort(), ["embed_frame_ancestors", "nodes", "projects"]);
  assert.equal((seed!.document.nodes as Record<string, { server_name: string }>).n1.server_name, "n1.example");
  assert.equal(seed!.assets.size, 0);
});

test("a seeded logo is stored as an asset named by its SHA-256", () => {
  logoFile("seed.png", PNG);
  const { config, seed } = parseConfig(themed("  logo: { file: seed.png, alt: Me }\n"), opts);
  const sha256 = createHash("sha256").update(PNG).digest("hex");

  assert.deepEqual((seed!.document.theme as Record<string, unknown>).logo, { asset: sha256, alt: "Me" });
  assert.deepEqual(seed!.assets.get(sha256), PNG);
  assert.deepEqual(checkSettings(seed!.document, { assets: seed!.assets }).settings.theme, config.theme);
});

test("a stored document gives the same settings as the file it came from", () => {
  const { config, seed } = parseConfig(base, opts);
  const { settings, warnings } = checkSettings(seed!.document);

  assert.deepEqual(settings.projects, config.projects);
  assert.deepEqual(settings.nodes, config.nodes);
  assert.deepEqual(warnings, []);
});

test("a stored document holds settings only, and is checked like the file", () => {
  const { seed } = parseConfig(base, opts);
  const doc = seed!.document as { projects: Record<string, Record<string, unknown>> };

  assert.deepEqual(documentProblems({ ...doc, listen: ":3000" }), ["/listen: unknown field"]);
  assert.deepEqual(documentProblems({ ...doc, projects: { cli: { ...doc.projects.cli, node: "n2" } } }), [
    '/projects/cli/node: unknown node "n2"',
  ]);
});

test("a stored document names its logo by an asset it was given", () => {
  const sha256 = createHash("sha256").update(PNG).digest("hex");

  assert.deepEqual(documentProblems({ theme: { logo: { file: "logo.png", alt: "Me" } } }), [
    "/theme/logo: needs asset: a stored revision names its logo by its SHA-256",
  ]);
  assert.deepEqual(documentProblems({ theme: { logo: { asset: sha256, alt: "Me" } } }), [
    "/theme/logo/asset: unknown asset: upload the logo first",
  ]);
  assert.match(problems(themed(`  logo: { asset: ${sha256}, alt: Me }\n`))[0], /^\/theme\/logo \(line 23\): needs file/);
});

test("projects are enabled unless paused", () => {
  const { config } = parseConfig(base.replace("    max_age: 15m", "    max_age: 15m\n    enabled: false"), opts);
  assert.equal(config.projects.cli.enabled, false);
  assert.equal(queueConfig(config).projects.cli.enabled, false);
  assert.equal(parseConfig(base, opts).config.projects.cli.enabled, true);
});
