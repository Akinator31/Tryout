# CLAUDE.md

Context and rules for working on this repository. Read this file in full at the start of every
session.

## What this project is

**Tryout** lets portfolio visitors try projects in their browser. Each visitor gets a dedicated,
disposable Docker container:

- **command-line** projects are served through a web terminal (**ttyd**) that the agent mounts
  read-only into the session; a terminal with a `port` (or `ttyd: image`) serves its own page;
- **graphical** projects are streamed through **Selkies** (WebSocket mode);
- each project has a **limit on concurrent sessions** and an app-managed **queue**;
- every session is a **fresh container** on its own `--internal` network, with no egress and a
  hardened specification; **gVisor** (`runsc`) is the default runtime.

The portfolio embeds `https://<control-plane>/embed/<project>` in an iframe.

**The project is public (GitHub, AGPL-3.0-or-later) and must not depend on the maintainer's own
infrastructure.** Everything environment-specific is configuration: Docker endpoint, node profile,
runtime, public URL template, caps. Never hard-code a domain, tunnel provider, reverse proxy,
host layout or architecture.

## Architecture (summary)

```
browser ─► control plane (TypeScript)   queue, tickets, /embed/<project>; calls nodes (never the reverse)
              ▼
           node: agent (Go)             only component with the Docker socket; hard-coded hardening
                 gateway (Go)           public reverse proxy /s/<id>/ or <id>.<SESSION_DOMAIN>; NO Docker socket
                   ▼
                 session container      per-session --internal network; gateway attached to it
```

Key facts that are easy to forget:

- **Control plane → agent** is mutual TLS 1.3 only: private CA from `tryout-certs`,
  `serverAuth` leaves for agents, a `clientAuth` leaf for the control plane, no token, no
  plain-HTTP mode. The dev compose file creates the PKI in a volume (`pki-ca`, `pki-node`).
- **Agent ↔ gateway** talk over a **unix socket in a shared volume**, never TCP: the gateway joins
  every session network, so a TCP admin port would be reachable from sessions.
- **Session URL = capability**: `/s/<26 base32 chars>/` (130 bits), or `<id>.<SESSION_DOMAIN>/`
  on a node that routes by subdomain (`SESSION_DOMAIN`, read by agent and gateway; one mode per
  node; the control plane holds a node down when its `public_url` does not match the
  `session_domain` of `/healthz`). There are no cookies; the gateway strips `Set-Cookie`,
  incoming `Cookie` and `Service-Worker-Allowed`, and enforces `frame-ancestors` and
  `Referrer-Policy: no-referrer`, in both modes.
- **Node profiles** (`NODE_PROFILE`):
  - `dev`: anything goes, local only;
  - `strict`: dedicated machine or VM, gVisor required;
  - `single-host`: shared machine, which requires a dedicated rootless daemon, cgroup v2 and gVisor.
    gVisor does not run rootless yet (google/gvisor#12575), so `docs/single-host.md` uses runc
    with `ALLOW_RUNC=true`, plus an nftables egress filter on the daemon's user and subuids.
  
  The agent refuses to start when a profile is not met. Outside `dev`, the runtime rule is an
  allowlist: only the runtime named `runsc`, as `DEFAULT_RUNTIME` and per session, because Docker
  also lists runc as `io.containerd.runc.v2`. `ALLOW_RUNC=true` is the documented opt-out and
  unlocks every runtime.
- **Desktop sessions**:
  - LinuxServer/Selkies images need `CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE`, `FOWNER` and
    `KILL` for their s6 init. Everything else is dropped.
  - The agent sets `SUBFOLDER=/s/<id>/` for base-path routing (`/` on a subdomain node).
  - It also sets defaults a project may override: 720p, 96 DPI, 15–30 fps, audio off.
  - It locks, with no override: file transfer, microphone, webcam, printing, gamepads, second
    screen.
- **Terminals**: the agent mounts the `TTYD_IMAGE` image (`apps/node/ttyd`, one static binary)
  at `/opt/tryout` with a Docker image mount (Engine API 1.48, so nodes need Docker 28+) and runs
  the image's entrypoint + command, or the project's `command`, in ttyd with locked options. CI
  publishes `tryout-ttyd` first and builds its digest into the agent (`internal/version`).
- **Measured costs**: gVisor uses 2–2.5× the CPU of runc for Selkies desktops on a Raspberry Pi 5,
  with negligible overhead for terminals. Without the resolution cap, a HiDPI client pushes near-4K
  at 60 fps and saturates a small node.
- **Config schema**: `schema/tryout.schema.json` validates the control plane's YAML
  (`$defs/bootstrap` + `$defs/settings`), stored settings revisions (`$defs/settings_document`)
  and the agent's `POST /v1/sessions` body (`$defs/workload` is shared). Edit only that file, then run
  `scripts/sync-schema.sh` to refresh its three copies; tests and CI fail on a stale copy.
- **Docker client**: a hand-written Engine API client (`apps/node/internal/dockerapi`, API
  v1.48), with no SDK dependency.
- **Docker Desktop**: its socket is `root:root` inside the VM, which is why the dev compose runs
  the agent as root.

## Repository layout

```
apps/control-plane/   TypeScript, Node ≥ 24 (native type stripping); src/queue/queue.ts is the core module.
                      src/: server.ts, cli.ts, log.ts + activity/, admin/, config/, queue/, db/, nodes/, metrics/,
                      public/ (one folder per area); test/ mirrors it, helpers in test/support/
apps/embed/           embed page: framework-free TypeScript, Vite build served by the control plane; visit.ts is the core
apps/admin/           admin UI: React + Chakra v3 (theme from packages/tokens), Vite build served on admin_listen
                      under /admin/ (control plane src/admin/ui.ts, per-answer CSP nonce for Emotion)
packages/tokens/      design tokens (in step with the Figma variables) + IBM Plex subsets (scripts/subset-fonts.sh)
apps/node/            Go, one image: thin cmd/{agent,gateway,certs}; internal/session (security policy:
                      request -> hardened container, pure), agent (Docker side), gateway, routes
                      (agent<->gateway contract), dockerapi, pki, registryauth, logging, metrics
deploy/               compose.dev.yaml, tryout.dev.yaml, .env.example (dev); node/, control-plane/ (production
                      examples from published images, docs/deployment.md; node/single-host/: nft egress
                      filter, its unit, cgroup delegation, docs/single-host.md)
schema/               tryout.schema.json (source of truth) + testdata/ fixtures shared by TS and Go
examples/cli-hello/   sample terminal project (its program only; the agent's ttyd serves it)
examples/desktop-hello/
                      sample desktop project (Mousepad on the LinuxServer Selkies Debian base)
scripts/              e2e/ (cli, metrics, admin, queue, sse, mtls, limits, reattach, subdomain, gpu .ts; deploy.sh),
                      check-image.sh, feasibility-node.sh, sync-schema.sh, subset-fonts.sh
docs/                 Zensical documentation (English)
SECURITY.md           threat model and profiles (included in the docs site)
```

## Documentation to read

Read these regularly to keep the project's behaviour in mind:

- before any change: `docs/architecture.md` and `SECURITY.md`;
- `docs/roadmap.md` for the milestones (M1–M5), what is provisional and what comes next.

Background research (not part of the repository) lives in `../Tryout-research/`: a hyperresearch
vault with the original stack study (in French) and its sources.

## Current status

- The proof of concept has been validated end to end:
  - terminal and desktop sessions, queue, heartbeat loss, cleanup, network isolation, profile
    refusal;
  - Selkies under gVisor on a Raspberry Pi 5 (arm64), behind a base path.
- The roadmap is organised in milestones (`docs/roadmap.md`). Done:
  - M1 Deployable: ghcr.io images; YAML config + JSON Schema; mTLS; per-IP limits; exit
    criteria checked on fresh VMs.
  - M2 Live: private project images; production guide and examples (`docs/deployment.md`,
    tested by `scripts/e2e/deploy.sh` with gVisor); gateway reattachment and reaping of
    `created` containers; packaging guide and `scripts/check-image.sh`; public repository;
    `v0.1.0` released (GitHub release notes, procedure in `docs/contributing.md`); a portfolio
    embeds Tryout in production.
  - M3 Design: embed page built from the Figma (`apps/embed`, `packages/tokens`; the
    control-plane image is built from the repository root), English and French, theme from the
    YAML (`theme.accent`, `theme.logo`, per-project `title`); Tryout logo in the README, docs
    site and embed favicon.
  - M4 Operate, released as `v0.2.0`: JSON logs (ids shortened to a 6-character prefix);
    agent `/metrics` (`internal/metrics`) and `/healthz`, version injected at build time
    (`internal/version`); control plane node health (`nodes/health.ts`) and `/metrics` with the
    agents' metrics relayed (`metrics/`); settings in Postgres as revisions (`config/store.ts`,
    `config/live.ts`, `cli.ts` import/export; `tryout.yaml` keeps the bootstrap and only seeds
    an empty database); admin accounts (`admin/auth.ts`, `admin/http.ts`); admin API
    (`admin/settings.ts`, `admin/sessions.ts`); admin UI (`apps/admin`: Projects with preview
    and embed snippet, Nodes, Embedding, Theme, Revisions, Sessions with stop, Accounts; one
    settings draft reviewed with a dry run before it is applied). Exit criteria checked on the
    dev stack.

  - M5 Hosting options, done (`v0.3.0` to `v0.5.0`): Go code split into thin `cmd/*` and `internal/` packages;
    terminals served by the agent's ttyd (`apps/node/ttyd`, `internal/session/ttyd.go`); both
    released as `v0.3.0`. Then isolated session bridges and the refusal of ignored resource
    limits; the single-host guide (`docs/single-host.md`, `deploy/node/single-host/`, CI job
    `e2e-single-host` running `NODE_USER=tryout scripts/e2e/deploy.sh`), also followed by hand on
    a fresh Debian 13 VM. Desktop sessions open once the Selkies backend answers
    (`api/websockets`, `nodes/runtime.ts` `readinessUrl`), as does `scripts/check-image.sh`.
    GPU desktop sessions, agent side (`docs/gpu.md`): `gpu: true` gets `GPU_DEVICES` as CDI
    devices under `runsc` with nvproxy only (the agent reads `runtimeArgs` from `/info`), capped
    by `GPU_SESSIONS` (`internal/agent/gpu.go`, label `tryout.gpu`); OpenGL through VirtualGL in
    the project image, no Vulkan. Control plane side: the queue takes a GPU slot per GPU ticket
    (`tickets.gpu`) against the `GPU_SESSIONS` read from `/healthz` (`nodes/health.ts`
    `gpuSessions`); dry-run warnings (`gpuWarnings`); admin `gpu` switch and node GPU line;
    `scripts/check-image.sh --gpu`; manual `scripts/e2e/gpu.ts` (no GPU in CI). Sample desktop
    project `examples/desktop-hello` (Mousepad, `baseimage-selkies:debiantrixie` by digest),
    checked in CI by `scripts/check-image.sh --kind desktop`, served by the dev stack.
    Virtual machine node guide (`docs/vm-node.md`): `strict` in a KVM VM, hypervisor firewall,
    runc inside the VM for desktops without GPU (`ALLOW_RUNC=true`, no new profile); followed
    by hand on Proxmox VE.
    Subdomain routing (`docs/exposure.md`): `SESSION_DOMAIN` on agent and gateway
    (`routes.ParseSessionDomain`, `gateway/host.go`), sessions at the root, `/s/` refused;
    `session_domain` on `/healthz`, checked by `nodes/routing.ts` (node down, dry-run refusal);
    node `probe_address` (`nodes/runtime.ts`, `node:http` since `fetch` drops `Host`);
    `scripts/check-image.sh --root`; dev stack `--profile subdomain` (agent-sub, gateway-sub,
    node `local-sub`, never alongside `agent`: two agents on one daemon fight) and
    `scripts/e2e/subdomain.ts` in CI.

  A Docker endpoint over SSH or TLS was dropped from M5: the agent shares a host with the
  gateway, so a remote daemon brings nothing without a new agent-to-gateway channel. gVisor in
  `single-host` waits upstream (google/gvisor#12575).

  After M5: admin **Activity** page (operator analytics, no phone-home): the queue hands each
  ended ticket to `onEnd`, `src/activity/activity.ts` keeps one row per visit in `visits` (no
  client address nor identifier) and aggregates at read time in the admin's time zone;
  `GET activity` (`admin/activity.ts`); setting `activity.retention_days` (default 395, 0 =
  off), pruned hourly; admin page `apps/admin/src/pages/Activity.tsx` from the Figma frame.
  Released as `v0.6.0`, with a queue fix: promotion only moves tickets still `waiting`.

  Then keys sent by the portfolio (an on-screen pad on a phone), released as `v0.7.0`: the embed page
  takes `{ tryout: "key", code, down }` from its parent (`apps/embed/src/keys.ts`) and hands it to
  the key page the gateway serves at `.tryout/keys` under each session (`gateway/keys.go`,
  `keys.js`), since the embed page is on another origin than the session.

  Next: no milestone planned yet (`docs/roadmap.md`).
- CI publishes `tryout-ttyd` (first), `tryout-node`, `tryout-control-plane`,
  `tryout-example-cli-hello` and `tryout-example-desktop-hello` to `ghcr.io/<owner>/` (`edge`,
  `sha-*`, semver on `v*` tags) after all tests pass.
- Repository: <https://github.com/Akinator31/Tryout> (Go module
  `github.com/Akinator31/Tryout/apps/node`, docs at <https://akinator31.github.io/Tryout/>).
- Queue state is in Postgres (`apps/control-plane/src/queue/queue.ts`), tested through its
  interface with PGlite locally and PostgreSQL in CI.
- Ticket changes are pushed over SSE (`GET /api/tickets/<id>/events`), with Postgres
  `LISTEN/NOTIFY` across instances; the open stream is the heartbeat. Polling remains
  for scripts.
- UI work (embed page, admin) starts from the maintainer's **Figma** designs, following the
  M3 design steps in `docs/roadmap.md`. The Figma file's location is in the persistent memory.

## Workflow skills

The `mattpocock-skills:*` skills are available. Use them at these moments:

| Moment | Skill |
|---|---|
| Before a large piece of work (queue model, mTLS, config format…) | `grilling`, to stress-test the design with the maintainer |
| Before restructuring a component or adding a module | `codebase-design` |
| Implementing behaviour with clear rules (queue, leases, agent policy) | `tdd` |
| Naming and domain vocabulary | `domain-modeling` |
| Exploring a UI from the Figma designs | `prototype` |
| Steps only a human can do (rootless daemon, gVisor, KVM VM, tunnels) | `wizard` |
| A real bug or a regression | `diagnosing-bugs` |
| Before opening or merging a PR | `code-review`, including the security invariants below |
| Editing this file | `writing-for-agents` |

The rules below take precedence over any skill convention: commit format, no AI mentions, no
decision records, English only.

## Commands

```bash
# Go (node)
(cd apps/node && test -z "$(gofmt -l .)" && go vet ./... && go test -race ./...)
# TypeScript (control plane)
(cd apps/control-plane && npm ci && npm run typecheck && npm test)   # TEST_DATABASE_URL for real Postgres
# TypeScript (embed page; the control plane needs its dist/ to start outside Docker)
(cd apps/embed && npm ci && npm run typecheck && npm test && npm run build && npm run size)
# TypeScript (admin UI; needed by the control plane outside Docker when admin_listen is set)
(cd apps/admin && npm ci && npm run typecheck && npm test && npm run build && npm run size)
# Shell
shellcheck scripts/*.sh scripts/e2e/*.sh examples/*/*.sh
# Docs
zensical build --clean --strict      # or: zensical serve
# Full local stack + end-to-end tests
docker build -t tryout-example/cli-hello:dev examples/cli-hello
docker build -t tryout-example/desktop-hello:dev examples/desktop-hello
cp deploy/.env.example deploy/.env
docker compose -f deploy/compose.dev.yaml up -d --build
node scripts/e2e/cli.ts && node scripts/e2e/metrics.ts && node scripts/e2e/admin.ts && node scripts/e2e/queue.ts && node scripts/e2e/sse.ts && node scripts/e2e/mtls.ts \
  && node scripts/e2e/limits.ts \
  && node scripts/e2e/reattach.ts http://localhost:3000 cli-hello -- \
       docker compose -f deploy/compose.dev.yaml up -d --force-recreate --no-deps gateway
# Subdomain node: one agent per Docker daemon at a time
docker compose -f deploy/compose.dev.yaml stop agent
docker compose -f deploy/compose.dev.yaml --profile subdomain up -d --build agent-sub gateway-sub
node scripts/e2e/subdomain.ts
docker compose -f deploy/compose.dev.yaml --profile subdomain down -v
# Production layout (deploy/node + deploy/control-plane); defaults to strict + gVisor.
# Docker Desktop: NODE_PROFILE=dev HOST_ADDR=host.docker.internal BIND_ADDR=127.0.0.1 CHOWN_CMD=: DOCKER_GID=0
# Single-host: NODE_USER=tryout, a user set up as in docs/single-host.md (needs sudo; CI only)
scripts/e2e/deploy.sh
```

CI (`.github/workflows/ci.yml`) runs all of the above, plus multi-arch image builds.
`.github/workflows/docs.yml` builds the Zensical site and deploys it to GitHub Pages from `main`.

## Rules

- **Language**: everything in the repository is in English: code, comments, docs, commits, PRs,
  issues. The maintainer writes in French; answer in French in conversation.
- **Commits**: follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`,
  `docs`, `ci`, `build`, `refactor`, `test`, `chore`, with an optional scope such as
  `feat(agent): …`), including documentation changes (`docs: …`).
  - **Title only.** No body, no description, no `Co-Authored-By` or any other trailer.
- **No mention of AI** (Claude, assistant, generated by…) in commits, PRs, issues, review comments,
  release notes or any other GitHub content.
- **Always update the documentation** when a change affects behaviour, configuration, security or
  operations, in the same change: the relevant `docs/` page and `SECURITY.md`. Lasting choices
  are discussed with the maintainer, then explained in the relevant page (usually
  `docs/architecture.md`). Keep the "Current status" section above up to date.
- **No ADRs or decision records**: design choices are discussed with the maintainer and
  implemented; the docs describe the project as it is.
- **Keep the docs in mind**: re-read the relevant pages (see above) before designing or changing
  something, rather than relying on memory.
- **Pull requests**: open one when a feature is finished, after running `code-review` and fixing
  its findings. Check Dependabot PRs regularly and recommend merge or close; ask the maintainer
  before merging or closing.
- **Remember across sessions**: save anything worth keeping between sessions in the persistent
  memory: decisions, the maintainer's preferences, environment facts that must not go into this
  public repository. Update this file when the project's state or rules change.
- **Security invariants** (do not weaken without the maintainer's agreement and a `SECURITY.md` update):
  - only the agent has a Docker socket;
  - PostgreSQL is reachable by the control plane only;
  - the hardening is hard-coded in the agent, not configurable;
  - sessions have no egress;
  - nodes never call the control plane;
  - the gateway admin API never listens on TCP.
