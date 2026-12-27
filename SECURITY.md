# Security policy

Tryout runs code in containers on behalf of anonymous visitors. Security is the core of the
project, not an add-on. This document describes the threat model, the protections in place, what
they do not cover, and how to report a vulnerability.

## Reporting a vulnerability

**Do not open a public issue.** Use GitHub private vulnerability reporting: the *Security* tab
of the repository, then *Report a vulnerability*.

Include the commit, the node profile, the runtime in use and a reproducible scenario. We aim to
send a first answer within 7 days.

## Supported versions

Fixes land on `main` and ship in the next release. Until 1.0, only the latest release is
supported: upgrade to it to get a fix.

## Threat model

### Actors

| Actor | Assumption |
|---|---|
| **Visitor** | Anonymous and potentially malicious. Has **full control** of whatever runs in their session: can run any program, kill the session's web server and replace it with their own, and serve arbitrary HTML from the session URL. |
| **Internet** | Anyone can reach the public gateway and control plane. |
| **Operator** | Trusted. Writes the configuration, chooses project images, administers nodes. |
| **Project images** | Provided by the operator and assumed benign, but executed for strangers: anything inside them is within the visitor's reach. |

### What we protect, in order

1. The node host and the operator's other services (e.g. a Dokploy instance and its databases).
2. The operator's local network.
3. The control plane and its PostgreSQL database, which hold the session ids (the credentials in
   the session URLs) and the settings (nodes, projects, images).
4. Other visitors' sessions.
5. The reputation of the operator's domain (phishing, cookies).
6. Service availability.

### Trust boundaries

```
Internet ──► gateway (no Docker socket) ──► session (hardened container, chosen runtime)
                                                │
                                   kernel: gVisor (Sentry) or host kernel (runc) or VM
                                                │
                   dedicated Docker daemon (rootless in single-host) ◄── agent (sole socket holder)
                                                ▲
                   control plane ───────────────┘  (the control plane calls the agent, never the reverse)
```

## Protections in place

They are **hard-coded in the agent**. Neither the control plane nor a project's configuration
can turn them off.

| Area | Measure |
|---|---|
| Privileges | `--cap-drop ALL`, `no-new-privileges`, never `--privileged`. Desktop sessions get back only `CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE`, `FOWNER` and `KILL`, required by the s6 init of LinuxServer images. |
| Resources | Per-session memory (swap included), CPU and PID limits; logs capped at 1 MB. Outside `dev`, the agent refuses to start on a daemon that would ignore the memory, CPU or PID limit (a rootless daemon whose cgroup controllers are not delegated, a kernel without them), and warns when it cannot limit swap. |
| Filesystem | Terminal: read-only root, tmpfs `/tmp`. Fresh container and volume for every session, removed at the end. |
| Web terminal | Terminal sessions run in the agent's own ttyd unless the project serves its own page (a `port`, or `ttyd: image`). ttyd comes from the node, not the project: the agent mounts the `TTYD_IMAGE` image (a single static binary, pinned by digest in published releases) read-only at `/opt/tryout`, through a Docker image mount, and starts it as the image's user with options the project cannot change: one client, the session's base path, no other listener. The project image only chooses the program ttyd runs (its entrypoint and command, or the project's `command`). The session can read the ttyd binary but not change it, for itself or for other sessions. |
| Network | One `--internal` network per session, with no route to the Internet, the LAN or the host. Its bridge has no address (gateway mode `isolated`): on an ordinary internal network, a container can still reach the bridge's address, and so any host service listening on all addresses. Only the gateway is attached to it. |
| Gateway | No access to the Docker socket. Its admin API listens on a unix socket shared only with the agent, never on a TCP port reachable from sessions. |
| Session authentication | The URL carries a 130-bit random id, in its path (`/s/<id>/`) or, on a node with `SESSION_DOMAIN`, as the first label of its host (`<id>.<SESSION_DOMAIN>`), checked on every request, WebSocket included. No cookies. A node routes one way only: a subdomain node answers `404` to `/s/<id>/` and to any host but `<id>.<SESSION_DOMAIN>`, and the control plane refuses a node whose `public_url` does not match the routing its agent reports. |
| Response headers | The gateway rewrites every response, whatever the session serves, in both routing modes: enforced `frame-ancestors`; `X-Frame-Options`, `Set-Cookie` and `Service-Worker-Allowed` stripped; `Referrer-Policy: no-referrer` (the URL is the secret); `nosniff`; `no-store`. Browser cookies are not forwarded to the session. With path routing, every session of a node shares one origin, and these keep one session's cookies and service workers away from the others; it still shares the origin's storage. With subdomain routing, each session has its own origin, but sibling hosts stay the same site (Tryout does not require the domain on the Public Suffix List), so a session could set a cookie on the parent domain: the same stripping applies. |
| Embed page | Served by the control plane with a strict Content-Security-Policy: scripts, styles, fonts and requests from its own origin only, no inline code, session frames only from the nodes' public URLs (any origin of the scheme if a `public_url` puts `{session}` deeper than the first label of its host, which the control plane warns about), framed only by `embed_frame_ancestors`. No third-party resource, font CDN included. Server messages are shown as text, never parsed as HTML. `Referrer-Policy: no-referrer`, so the session URL in the nested frame never leaks. The operator's theme (accent and logo) is served from the same origin, so the policy does not widen for it; project titles are escaped in the HTML and written as text. |
| Key page | The gateway serves one page of its own on each session's origin, `.tryout/keys`, behind the same session id: a fixed script under a Content-Security-Policy that allows that script by hash and nothing else, with the same `frame-ancestors`. It presses keys from a closed list in the session's page, on messages from the page that frames it only. The embed page forwards messages from its own parent only, so the origins in `embed_frame_ancestors` can type in the session of the visitor they show it to: list only sites you trust. The visitor controls what the session serves and could read those keys, which are their own. |
| Theme logo | A file the operator chooses, possibly an SVG. Read once at startup, at most 64 KB, accepted only if its content is an SVG, PNG or WebP image. The page shows it with `<img>`, where an SVG runs no script; opened on its own, it is served with `nosniff` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, so it cannot run anything either. |
| Selkies features | File transfer, microphone, webcam, printing, gamepads and second screen are disabled and locked. The visitor cannot re-enable them. |
| Lifetime | Maximum session age. A session ends about 30 s after its heartbeat is lost (the event stream closes or polling stops). A peer that vanishes without closing its connection is only detected when the TCP connection or the proxy times out (about 11 minutes with Linux TCP keepalive defaults on a direct connection). The maximum age bounds an active session; a waiting ticket keeps its place until then. The agent keeps a safety net: it removes expired containers and orphan networks even if the control plane is gone. |
| Session requests | The agent validates every session request against the JSON Schema shared with the control plane: unknown fields are refused, and so are environment variables the agent sets itself. |
| Call direction | The control plane calls the agent, never the reverse, over mutual TLS 1.3 with a private CA. The agent accepts only a client certificate with the `clientAuth` usage; the control plane accepts only an agent certificate with the `serverAuth` usage that names the node it called. A node's certificate cannot impersonate the control plane or another node. The node holds no credential towards the rest of the infrastructure, except an optional read-only registry token for private project images. |
| Per-IP limits | An IP address (an IPv6 /64) may hold 4 live tickets, create 10 tickets a minute and keep 8 event streams open, by default. Beyond that the control plane answers `429`. A single client cannot monopolise a queue. The address comes from the connection, or from forwarding headers only when the connection comes from a configured trusted proxy. It is stored in clear with the ticket (hashing would protect little: every IPv4 address can be hashed in seconds) and deleted 5 minutes after the ticket ends; it is never logged. |
| Logs | Session and ticket ids appear in log lines only as a 6-character prefix, wherever they occur (container names and error messages included), so reading the logs does not give access to a session. Visitor IP addresses are never logged: the gateway removes the peer address from the error lines of Go's HTTP server and proxy. |
| Admin listener | Off unless `admin_listen` is set. It serves the admin API, behind a login, and `/metrics`, behind a bearer token (`admin_metrics_token`) or open without one: the control plane warns when `/metrics` is open on an address other than loopback. Agents' metrics are relayed through it: the control plane reads at most 1 MB and 2000 series per node, relays only `tryout_` families, rebuilds every sample with the node's own `node` label, and drops invalid lines and HELP texts, labels the node set itself (`node`, `__name__`…) and the control plane's own metric names, so a compromised node cannot break the scrape, flood Prometheus or report for another node. Concurrent scrapes share one round of calls to the nodes. Error answers of the agent API are read up to 4 KB. |
| Admin accounts | Local accounts, made from the command line first, with no sign-up. Passwords of 12 to 1024 characters, hashed with scrypt (N = 2^17, r = 8, p = 1); each instance runs two hashes at once and queues 16, so a burst of logins cannot exhaust its memory. Failed logins are limited to 10 per account name and 20 per client address in 15 minutes, across instances; an unknown name is checked against a dummy hash and limited like a known one, so neither timing nor locks reveal which names exist. The limit is checked before and counted after each password check, so concurrent attempts may exceed it by a few. The per-account limit lets anyone who reaches the admin listener keep an account locked; `set-password` on the command line clears it. Sessions are random 256-bit tokens, stored as SHA-256, ending after 12 hours idle and 7 days in any case; a password change ends the account's other sessions, a deletion all of them. The cookie is `__Host-`, `HttpOnly`, `Secure` and `SameSite=Strict`; requests that change something also need a JSON body and an `Origin` naming the host. A login is refused unless its `Origin` is HTTPS or `localhost`, where the browser keeps a `Secure` cookie. Actions taken with the command line are not logged: they need a shell on the control plane and access to the database. Admin API answers are never framed, and never cached except logos (see below). Each login, logout and account change is logged with the account name, never the client address. |
| Admin settings and sessions API | A signed-in account publishes settings, so it decides which images run on which nodes: every account is trusted like the operator. Each publication, rollback and logo upload is logged with the account name, and each revision keeps its author. The dry run makes the control plane call `/healthz` on the agent URLs of the submitted document, over mutual TLS, presenting its client certificate, with a 3-second deadline and answers capped at 64 KB; it reports whether each agent answered, with the reason cut to 200 characters (a refused connection, a certificate error, the agent's own error), which an account could use to probe what the control plane reaches. Logos are sniffed when stored and served with their own type, `nosniff` and a `sandbox` Content Security Policy that allows inline styles only and no framing, so an SVG can neither run scripts, load anything nor be framed; since their URL names their content, the browser may keep them privately for a day, unlike other admin answers. The node health shown to admins keeps only the known, well-typed fields of the agent's report. The sessions list never shows a session's URL, which is the credential that opens it, nor the visitor's address; an account can stop any session, and each stop is logged with the account name and the ticket's 6-character prefix. |
| Admin interface | Static files built into the control plane's image and served on the admin listener only, under `/admin/`. Its Content-Security-Policy allows scripts, fonts and API calls from its own origin only, styles from its stylesheet or carrying a nonce drawn afresh for each HTML answer (Chakra UI inserts styles at run time), images from itself, `data:` and `blob:`, frames from `public_url` only, for the project preview (none without it or with `admin_preview: false`), and no framing (`frame-ancestors 'none'`); the HTML is never cached and sends no referrer. It holds no secret: the session stays in the `HttpOnly` cookie, and after sign-in it only returns to a path of the app. Pending settings changes stay in the tab's `sessionStorage` (no secrets live in the settings) until applied, discarded or signed out; every publication still goes through the server's checks. The project preview is the public embed page in a frame, started by a click: it gets no admin privilege, takes a queue slot like a visitor, and works only if the operator lists the admin's origin in `embed_frame_ancestors`. |
| Activity | Each finished visit is kept for the admin's Activity page, `activity.retention_days` days (395 by default, `0` records nothing): project, node, arrival, wait, session length, outcome and GPU flag. Never the client address, the ticket or session id, nor anything that tells two visits of one visitor apart. Nothing is sent outside the deployment. |
| State store | PostgreSQL is reachable by the control plane only: the dev compose file and the production example (`deploy/control-plane`) put it on an internal network that no node component joins. It holds the queue, the settings revisions and the visits, which are checked by the same schema as the file before they are stored; no secret is stored in it. |
| GPU | Off unless the node sets `GPU_DEVICES`. Only a desktop that asks for it gets the GPU, as CDI devices, and only under `runsc` with nvproxy, whatever the profile or `ALLOW_RUNC`: the agent refuses to start when the `runsc` runtime lacks `--nvproxy`, and refuses a GPU session under any other runtime. `GPU_SESSIONS` caps the GPU sessions. See [GPU sessions](#gpu-sessions). |
| Prerequisites | The agent **refuses to start** if the declared profile is not met (see below). |

## Node profiles

The profile is declared per node (`NODE_PROFILE`). It describes the situation of the machine that
runs sessions. Operators run Tryout on very different machines (a dedicated VM, one small server
running everything, a laptop), so the isolation level is a deployment choice checked at startup,
not a code fork.

### `strict`: dedicated machine or VM

- **Assumes**: a host or VM running nothing else, ideally on an isolated network (VLAN), with no
  secrets towards the rest of the infrastructure.
- **The agent requires** gVisor (`runsc`). Any other runtime (`runc`, `io.containerd.runc.v2`,
  Kata…) is accepted only with `ALLOW_RUNC=true`, for the default runtime and for each session.
  The rule is an allowlist because the daemon can list runc under other names, and the agent
  cannot judge the isolation of an unknown runtime.
- **If a session escapes**, the attacker gets a disposable machine. Reinstall it.
- **Residual risk**: lateral movement if the network is not segmented; resource exhaustion.

#### Virtual machine node

A `strict` node can be a VM on a hypervisor that runs other things (`docs/vm-node.md`). The VM
is then the boundary: a session that escapes its container gets the VM, not the host, and a
firewall on the hypervisor, out of the VM's reach, keeps it off the LAN and the hypervisor.

- **gVisor in the VM** (the default): sessions are isolated from each other as on any `strict`
  node.
- **runc in the VM** (`ALLOW_RUNC=true`, for desktops without GPU, at about half the CPU of
  gVisor): one kernel flaw is enough to leave a container, and every session of the VM shares
  that kernel. An escaped session controls the VM's Docker daemon, so the other sessions, their
  screens and what their visitors type, the node's certificate and its registry token. The guide
  advises a runc VM for projects of the same, low trust, and a gVisor VM for the rest, each its
  own node.
- **The agent cannot check** that it runs in a dedicated VM: `strict` with `ALLOW_RUNC=true` is
  the operator's statement that the VM is the boundary.

### `single-host`: machine shared with other services

- **Assumes**: the machine also runs important services, and keeps no secret in files every
  user can read.
- **The agent requires**:
  - a **dedicated rootless Docker daemon**, never the main root socket;
  - **cgroup v2**, otherwise resource limits are silently ignored in rootless mode;
  - **gVisor**, unless `ALLOW_RUNC=true`, a documented weaker opt-out. Without it, the agent
    accepts no runtime but `runsc`, for the default runtime and for each session.
- **Today, runc**: gVisor does not run under a rootless daemon
  ([google/gvisor#12575](https://github.com/google/gvisor/issues/12575)), so the single-host
  guide (`docs/single-host.md`) sets `ALLOW_RUNC=true`. The agent keeps requiring `runsc`
  without it, so that gVisor can take over once it runs rootless.
- **The guide adds**: a dedicated user with no `sudo` and no access to the root daemon, which
  owns the rootless daemon, the agent, the gateway and the sessions; and an nftables table
  that lets that user and its subordinate uids reach the public Internet only, never the
  host's own addresses, private ranges or cloud metadata, with DNS sent to a public resolver
  (`deploy/node/single-host/tryout-egress.nft`). Two gaps are left to the operator: a DNS
  stub on the host's loopback (systemd-resolved) stays reachable, so queries reach its
  upstream; and with global IPv6 on the LAN, the host's own prefixes must be added to the
  table.
- **If a session escapes** its container (a runc or kernel flaw), it runs on the host as one of
  the user's subordinate uids, or as the user itself. It can read what every user can read; as
  the user, it also controls the rootless daemon, so every session, the node's certificate and
  its registry token. The egress filter keeps it off the host's services, the LAN and the
  metadata endpoints. Reaching root takes a second, local privilege escalation flaw.
- **Residual risk**: with runc, a single kernel flaw is enough to leave the container. For a
  host whose other services are valuable, run sessions in a
  [virtual machine node](#virtual-machine-node) in the `strict` profile instead.

### `dev`: local development

No guarantee. The regular Docker socket and any runtime are accepted. Never expose it to the
Internet.

## Choosing a runtime

| Runtime | Isolation | Measured cost |
|---|---|---|
| `runc` | Shared host kernel; only the surface filtered by seccomp and AppArmor protects it. | Baseline. |
| `runsc` (gVisor) | The container talks to a kernel reimplemented in user space. The host kernel is reached only through a small, filtered set of calls. | Negligible for terminals. **2 to 2.5× more CPU** for a software-encoded desktop session (see the Performance page, `docs/performance.md`). |
| runc in a dedicated VM (KVM) | The VM's kernel is shared by its sessions; the hypervisor protects the host and the rest of the network. | Memory set aside for the VM; about the CPU cost of runc. |

On a small node, desktop sessions force a choice between gVisor (fewer sessions), runc (weaker
isolation) and runc in a VM node (memory, and no isolation between the VM's sessions beyond
runc's). A VM per session (Kata, Firecracker) is neither documented nor tested. Sysbox is not
offered: an analysis reports that it greatly increases the reachable kernel attack surface.

## Deployment recommendations

The production example files (`deploy/node`, `deploy/control-plane`, see the Production
deployment page, `docs/deployment.md`) follow these recommendations where a compose file can:
read-only containers with no capabilities and `no-new-privileges` for the agent, the gateway
and the control plane, `strict` and gVisor by default, and an agent port that must be
published on an address you choose.

- **Serve sessions from a dedicated domain**, not the one of your site or other services. A
  visitor can serve any page from their session: on a shared domain, they could phish in your
  name or set cookies on the parent domain. This holds for `SESSION_DOMAIN` too: a session at
  `<id>.sbx.example.org` can set a cookie for `example.org`, which your main site would receive.
- **Isolate the node's network**: it must not be able to open connections to your LAN or your
  infrastructure. Docker bypasses UFW, so filter in the `DOCKER-USER` chain. A single-host
  node has no bridge on the host: the guide's nftables table filters its user instead.
- **Never mount the main daemon's socket into the agent** in `single-host`. Holding that socket
  is equivalent to root on the host.
- **Keep the kernel, Docker, runc (≥ 1.2.8 or 1.3.3) and gVisor up to date.** Several past
  container escapes (CVE-2019-5736, CVE-2024-21626, CVE-2025-31133/52565/52881) were fixed in
  runc.
- **Pin project images by digest**, and do not build images on the node. Run Tryout itself from
  the published images (see the Published images page, `docs/published-images.md`), pinned
  by digest, and check their provenance.
- **Give the agent a read-only registry token** for private project images
  (`REGISTRY_AUTH_FILE`), limited to those images, on an account that owns nothing else of
  value. A session that escapes its sandbox could read it. The credentials stay on the node:
  they are never part of the control plane's configuration nor of a session request, so the
  control plane holds no registry secret and a session request cannot choose credentials.
- **Keep AppArmor and seccomp enabled** on the host.
- **Keep the Tryout CA key on your own machine.** Never copy `ca/ca.key` to a node or to the
  control plane, and use a CA dedicated to Tryout: an agent accepts any client certificate with
  the `clientAuth` usage from the CA it trusts. There is no revocation list: after a leak of the
  control plane's key or of the CA, issue a new CA (see the Certificates page,
  `docs/certificates.md`).
- **Keep the agent API off the Internet** even with mutual TLS: a private network, a VPN or a
  tunnel that carries TLS end to end. Besides sessions, it serves `/healthz` and `/metrics`,
  which tell the node's version, profile, runtimes and load per project to whoever holds the
  control plane's certificate; they carry no session id or visitor address.
- **Keep `admin_listen` off the Internet.** It serves the admin API, which controls the settings,
  and `/metrics`, which tells queue lengths, projects and node versions. Bind it to a private
  address or to loopback, reach it over HTTPS or an SSH tunnel, and set `admin_metrics_token`
  for Prometheus. To reach it from anywhere, put an identity-aware proxy in front, which signs
  the operator in before any request reaches the listener; the admin login stays a second
  barrier. Use long, unique admin passwords: an account can change what nodes run.
- **Declare your reverse proxies in `client_ip.trusted_proxies`**, and only them. Without it,
  every visitor behind the proxy shares its address and its limits; with a block that is too
  broad, a visitor can claim any address in `X-Forwarded-For`. Rate limiting raw requests at the
  proxy is a useful complement.
- **Keep PostgreSQL private to the control plane.** Never expose it on a network that nodes or
  the Internet can reach, and use a strong password. It holds the ids of live sessions and the
  settings: whoever can write to it chooses the images that nodes run and the origins allowed to
  frame the embed page. The node's hardening does not depend on it: it is hard-coded in the
  agent. No secret is stored there; the TLS keys stay files.

## GPU sessions

A node with `GPU_DEVICES` gives its NVIDIA GPU to the desktops that ask for it (`gpu: true`),
through gVisor's nvproxy (see [GPU desktop sessions](gpu.md)).

- **What nvproxy filters**: the session still runs on gVisor's kernel. Its GPU calls are
  forwarded to the host driver only if they are on nvproxy's list for that driver version, and
  gVisor backs only the `nvidiactl`, `nvidia-uvm` and `nvidia#` device files: the DRM and modeset
  devices appear in the container but do nothing. Under
  runc, the session would reach every ioctl of the NVIDIA kernel driver and its DRM and modeset
  devices; the agent never gives a GPU under runc.
- **What it does not**: the allowed calls reach the real driver with arguments the visitor
  chooses. gVisor documents that nvproxy is much less effective against driver flaws on those
  calls, and NVIDIA's bulletins regularly fix privilege escalation and cross-process memory
  access flaws in that layer. A GPU node therefore trusts the NVIDIA driver on top of gVisor:
  keep it up to date, within the versions gVisor supports, and run GPU sessions on a dedicated
  machine or VM (`strict`).
- **No isolation between GPU sessions**: without MIG or vGPU, sessions share the GPU's memory
  and engines, with no memory or fault isolation beyond what the driver enforces between
  processes, and no cap on a session's GPU memory or compute. A session can fill the GPU memory
  or keep the GPU busy and degrade the others; `GPU_SESSIONS` only bounds their number.
- **The NVIDIA Container Toolkit** only generates the CDI specification; the agent asks Docker
  for CDI devices and never uses the toolkit's runtime hooks, the path of its past container
  escapes. Project images are chosen by the operator, not by visitors.

## Known limitations

- **Per-IP limits** count visitors by IP address (IPv6: by /64). Visitors behind one shared
  address share one budget, and an attacker with many addresses gets many budgets. Each control
  plane instance counts open event streams on its own.
- **A session URL can be shared** by the visitor who received it. This is by design: it only
  grants access to that session, for its lifetime.
- **Resource-exhaustion denial of service** remains possible within the configured limits.
  Without egress, a session cannot be used as a relay or mine towards the outside, but it does
  use its CPU quota.
- **CPU side channels** (Spectre and variants) between sessions sharing a host are not covered.
  A VM node keeps its sessions apart from the host and from other VMs only to the extent of the
  hypervisor's mitigations, never from each other.
