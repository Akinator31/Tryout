<div align="center">

<img src="docs/assets/readme/banner.png" alt="Tryout: your projects, live, in your visitors' browser" width="100%">

### Let portfolio visitors try your projects in their browser, each in a disposable, sealed container

A terminal or a full Linux desktop, streamed into an iframe on your portfolio, with a queue, an
admin interface, and nothing left behind when the visitor leaves.

[![CI](https://github.com/Akinator31/Tryout/actions/workflows/ci.yml/badge.svg)](https://github.com/Akinator31/Tryout/actions/workflows/ci.yml)
[![Documentation](https://github.com/Akinator31/Tryout/actions/workflows/docs.yml/badge.svg)](https://akinator31.github.io/Tryout/)
[![Release](https://img.shields.io/github/v/release/Akinator31/Tryout?label=release&color=ffb000)](https://github.com/Akinator31/Tryout/releases)
[![License](https://img.shields.io/badge/license-AGPL--3.0--or--later-ece9e2)](LICENSE)
<br>
[![Go](https://img.shields.io/badge/Go-node-00ADD8?logo=go&logoColor=white)](apps/node)
[![TypeScript](https://img.shields.io/badge/TypeScript-control%20plane-3178C6?logo=typescript&logoColor=white)](apps/control-plane)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2024-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-28%2B-2496ED?logo=docker&logoColor=white)](https://docs.docker.com/engine/)
[![gVisor](https://img.shields.io/badge/sandbox-gVisor-4285F4?logo=google&logoColor=white)](https://gvisor.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-%E2%89%A5%2014-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Images](https://img.shields.io/badge/images-amd64%20%7C%20arm64-lightgrey?logo=linux&logoColor=white)](docs/published-images.md)

[**Documentation**](https://akinator31.github.io/Tryout/) ·
[**Quickstart**](https://akinator31.github.io/Tryout/quickstart/) ·
[**Deploy**](https://akinator31.github.io/Tryout/deployment/) ·
[**Package a project**](https://akinator31.github.io/Tryout/packaging/) ·
[**Security**](SECURITY.md)

<img src="docs/assets/readme/hero.gif" alt="A portfolio page: the visitor presses Try it live, a terminal opens in the page, writing to /etc fails on a read-only filesystem and a connection to the Internet fails" width="90%">

</div>

---

## Table of contents

- [Overview](#-overview)
- [Features](#-features)
  - [For your visitors](#for-your-visitors)
  - [Sealed sessions](#sealed-sessions)
  - [For you, the operator](#for-you-the-operator)
  - [Where it runs](#where-it-runs)
- [Getting started](#-getting-started)
- [Package a project](#-package-a-project)
- [Architecture](#-architecture)
- [Security model](#-security-model)
- [Tech stack](#-tech-stack)
- [Project layout](#-project-layout)
- [Tests and continuous integration](#-tests-and-continuous-integration)
- [Documentation](#-documentation)
- [Contributing](#-contributing)
- [License](#-license)

---

## 🚀 Overview

A screenshot shows a project; Tryout lets people **use** it. A visitor of your portfolio presses a
button and gets their own container, running your project, streamed into the page:

- **command-line projects** open in a web terminal (ttyd);
- **graphical projects** are a real Linux desktop, streamed over WebSocket (Selkies);
- each project has a **limit on concurrent sessions**, and everyone else waits in a **queue**;
- each session is a **fresh container**, with **no network access**, destroyed when the visitor
  leaves or when its time is up.

Your portfolio only embeds an iframe:

```html
<iframe src="https://tryout.example.org/embed/my-project"
        allow="clipboard-read; clipboard-write; autoplay; fullscreen; keyboard-map"></iframe>
```

Tryout is self-hosted: one control plane, and as many nodes as you like, on your own machines.
Everything that depends on your environment (Docker hosts, domains, tunnels or reverse proxies,
runtimes, limits) is configuration.

> **Status: 0.x.** Released versions are on the
> [releases page](https://github.com/Akinator31/Tryout/releases). Until 1.0, configuration and
> APIs may change between minor versions; see the [roadmap](docs/roadmap.md).

---

## ✨ Features

### For your visitors

<table>
<tr>
<td width="50%"><img src="docs/assets/readme/desktop.png" alt="A Mousepad window on a Linux desktop, streamed in the page, with the session bar below: Hello desktop, 14:32 left, End"></td>
<td width="50%"><img src="docs/assets/readme/terminal.png" alt="A terminal in a portfolio page: writing to /etc fails on a read-only filesystem, and a connection to the Internet fails"></td>
</tr>
<tr>
<td align="center"><sub>A full Linux desktop, streamed into the page</sub></td>
<td align="center"><sub>A terminal, ready in under a second</sub></td>
</tr>
</table>

<table>
<tr>
<td width="33%"><img src="docs/assets/readme/card-starting.png" alt="Starting Hello desktop, this takes a few seconds"></td>
<td width="33%"><img src="docs/assets/readme/card-queue.png" alt="1, your place in line: keep this tab open to hold it, your session starts by itself"></td>
<td width="33%"><img src="docs/assets/readme/card-ended.png" alt="Session ended: the container and its files are deleted, Start again"></td>
</tr>
<tr>
<td align="center"><sub>Starting</sub></td>
<td align="center"><sub>Waiting in line</sub></td>
<td align="center"><sub>Ended, nothing kept</sub></td>
</tr>
</table>

- **One click, no account, no install**: the embed page asks for a session and opens it as soon
  as it is ready.
- **Terminals** run your program in the agent's own ttyd, or in your image's web terminal.
- **Desktops** are any LinuxServer/Selkies image: an editor, a game, a GUI tool. OpenGL with
  a GPU on nodes that have one.
- **A fair queue**: past the limit, visitors see their place in line, updated live over
  server-sent events; the session starts by itself when a slot frees up.
- **Time left** and an **End** button on every session; a session also ends about 30 s after
  its tab closes.
- **Your look**: an accent colour and a logo, a title per project, in English and French.
- **Per-IP limits** on tickets and streams, so one visitor cannot hold every slot.

### Sealed sessions

Every visitor gets a container nobody else ever used, removed at the end. The hardening is
written into the agent, not left to configuration:

- **gVisor** (`runsc`) by default: the session talks to a user-space kernel, not the host's;
- **no egress**: each session sits alone on its own internal network, which only the gateway
  joins;
- **every capability dropped**, `no-new-privileges`, read-only root for terminals, memory, CPU
  and PID limits;
- **the session URL is the credential**: 130 random bits, never logged in full, no cookies, and
  the gateway strips the headers that could leak across sessions;
- **mutual TLS 1.3** between the control plane and the nodes, and nodes never call back.

See the [threat model](SECURITY.md).

### For you, the operator

<p align="center">
<img src="docs/assets/readme/admin.gif" alt="The admin: the Activity page with visits per day, how visits ended and per-project figures, then Sessions, Projects, a project page and Nodes" width="90%">
<br>
<sub>The admin interface: activity, live sessions, projects and nodes</sub>
</p>

<table>
<tr>
<td width="50%"><img src="docs/assets/readme/admin-activity.png" alt="Activity: visits per day over 30 days, how visits ended, median session and wait per project"></td>
<td width="50%"><img src="docs/assets/readme/admin-sessions.png" alt="Sessions: every live and waiting ticket with its state, time left and a Stop button"></td>
</tr>
<tr>
<td align="center"><sub>Activity: what visitors did, with no personal data</sub></td>
<td align="center"><sub>Every live ticket, with Stop</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/assets/readme/admin-project.png" alt="A project page: sessions, queue, node load, live sessions, settings, preview and the embed snippet"></td>
<td width="50%"><img src="docs/assets/readme/admin-nodes.png" alt="Nodes: each node with its health, agent version, profile, runtime and routing"></td>
</tr>
<tr>
<td align="center"><sub>A project: load, preview and the snippet to embed</sub></td>
<td align="center"><sub>Nodes and their health</sub></td>
</tr>
</table>

- **An admin interface** to add projects and nodes, pause or remove a project, preview it as a
  visitor and copy its iframe snippet.
- **Settings as revisions** in Postgres: every change is reviewed as a diff, checked by a dry run
  (schema, node reachability, GPU capacity) and applied live to every instance; any revision
  can be rolled back.
- **Live sessions** with a Stop button, and the **Activity** page: visits per day, how they
  ended, median session and wait per project. Visits keep no address and no identifier, and
  nothing is ever sent outside your deployment.
- **Prometheus metrics** for the control plane and every node, relayed through one endpoint,
  **JSON logs** with shortened ids, and `/healthz` on every agent.
- **Several control plane instances** can share one database: the queue and its caps hold across
  them.

### Where it runs

| Node profile | For | Sandbox |
|---|---|---|
| `strict` | a dedicated machine or VM | gVisor required |
| `single-host` | a shared machine, with a dedicated rootless Docker daemon and an nftables egress filter | runc for now ([upstream gVisor issue](https://github.com/google/gvisor/issues/12575)) |
| `dev` | your laptop | none, local only |

- **Official images** for `amd64` and `arm64`, from a Raspberry Pi 5 to a GPU server.
- **GPU desktops** under gVisor with nvproxy, capped per node.
- **Path or subdomain routing**: `/s/<id>/` behind any reverse proxy or tunnel, or
  `<id>.<domain>` for a separate origin per session.
- **KVM virtual machines** as nodes, with a guide for Proxmox VE.

---

## 🏁 Getting started

### Try it locally

**Requirements**: Docker Engine 26+ with Compose 2.23+ (or a recent Docker Desktop), and Node.js
24+ for the end-to-end tests. The `dev` profile gives **no security guarantee**.

```bash
docker build -t tryout-example/cli-hello:dev examples/cli-hello
docker build -t tryout-example/desktop-hello:dev examples/desktop-hello
cp deploy/.env.example deploy/.env
docker compose -f deploy/compose.dev.yaml up -d --build
```

Then open **<http://localhost:3000/demo>**, a page that plays the portfolio: each *Try it* button
opens an embed. For the admin interface at <http://localhost:9090/admin/>, create an account
first:

```bash
docker compose -f deploy/compose.dev.yaml exec control-plane node apps/control-plane/src/cli.ts create-user admin
```

See the [local quickstart](https://akinator31.github.io/Tryout/quickstart/) for the end-to-end
tests and the subdomain node.

### Deploy for real visitors

Run nodes and the control plane from the [published images](docs/published-images.md):

1. create the mutual TLS certificates with `tryout-certs`;
2. start a **node** (agent + gateway) on a machine with Docker 28+ and gVisor;
3. start the **control plane** and its Postgres;
4. expose the control plane and the gateway, through a reverse proxy or a tunnel;
5. embed `/embed/<project>` in your portfolio.

The [production deployment guide](https://akinator31.github.io/Tryout/deployment/) walks through
each step with ready-made compose files (`deploy/node`, `deploy/control-plane`). See also
[single-host](https://akinator31.github.io/Tryout/single-host/), [VM
nodes](https://akinator31.github.io/Tryout/vm-node/), [GPU](https://akinator31.github.io/Tryout/gpu/)
and [public exposure](https://akinator31.github.io/Tryout/exposure/).

---

## 📦 Package a project

A project is a regular Docker image that follows a small contract:

| Kind | What the image does |
|---|---|
| Terminal | Nothing special: its entrypoint (or the project's `command`) runs in the agent's ttyd. |
| Terminal with its own page | Serves HTTP on its `port`, under `$TRYOUT_BASE_PATH`. |
| Desktop | A LinuxServer/Selkies image with your program in its autostart. |

It needs no network, and exists for the node's architecture. Then declare it in the admin, or in
YAML:

```yaml
projects:
  my-project:
    title: My project
    node: home
    image: ghcr.io/me/my-project:1.0@sha256:…
    kind: terminal
    max_sessions: 3
    max_age: 10m
```

`scripts/check-image.sh` runs an image the way a node would and checks it against the contract.
See [Project images](https://akinator31.github.io/Tryout/project-images/) and
[Packaging a project](https://akinator31.github.io/Tryout/packaging/), with a terminal and a
desktop example from scratch.

---

## 🏗️ Architecture

```mermaid
flowchart TB
    Visitor["Visitor's browser<br/>(your portfolio)"]
    Admin["Operator's browser"]
    subgraph CP["Control plane (TypeScript)"]
        direction LR
        Queue["Queue, tickets<br/>embed page, admin"]
        PG[("PostgreSQL")]
        Queue --- PG
    end
    subgraph Node["Node"]
        direction LR
        Agent["Agent (Go)<br/>only Docker socket<br/>hard-coded hardening"]
        Gateway["Gateway (Go)<br/>public proxy<br/>no Docker socket"]
        S1["Session<br/>own internal network"]
        S2["Session<br/>own internal network"]
        Agent -- "unix socket" --- Gateway
        Gateway --> S1
        Gateway --> S2
    end
    Visitor -- "embed page, queue (SSE)" --> Queue
    Admin -- "admin API" --> Queue
    Queue -- "mutual TLS 1.3" --> Agent
    Visitor -- "session URL" --> Gateway
```

- **The control plane** holds the queue and the settings in Postgres, serves the embed page and
  the admin, and calls the nodes. Nodes never call it.
- **The agent** is the only component with the Docker socket. It turns a request into a hardened
  container, attaches the gateway to the session's network, and reaps what outlives its time.
- **The gateway** is the only public part of a node. It routes `/s/<id>/` or `<id>.<domain>` to
  its session and rewrites every answer's headers.

| Component | Role |
|---|---|
| [`apps/control-plane`](apps/control-plane) | Queue, tickets, embed page, admin API, settings, metrics (Node.js ≥ 24) |
| [`apps/embed`](apps/embed) | The embed page: framework-free TypeScript, under 25 KB of scripts and styles |
| [`apps/admin`](apps/admin) | The admin interface: React, Chakra UI, TanStack Query |
| [`apps/node`](apps/node) | `tryout-agent`, `tryout-gateway` and `tryout-certs`, one Go image |
| [`apps/node/ttyd`](apps/node/ttyd) | The web terminal mounted read-only into terminal sessions |
| [`schema/`](schema) | The JSON Schema shared by the control plane's YAML and the agent's API |

Read the [architecture](https://akinator31.github.io/Tryout/architecture/) for the queue in
Postgres, the session lifecycle and the choices behind them.

---

## 🔒 Security model

Running strangers' code is the whole point, so the design assumes a hostile session:

- **only the agent has a Docker socket**; the gateway, the public part, has none;
- **the hardening is hard-coded** in the agent, not configurable;
- **sessions have no egress**, and a node outside `dev` refuses to start on a runtime other than
  gVisor unless you opt out explicitly;
- **nodes never call the control plane**, and **Postgres** is reachable by the control plane only;
- **the gateway's admin API** listens on a unix socket shared with the agent, never on TCP.

The [security page](SECURITY.md) has the full threat model, each node profile, and how to report
a vulnerability.

---

## 🧰 Tech stack

| Domain | Tools |
|---|---|
| Node (agent, gateway, certificates) | [Go](https://go.dev/), the Docker Engine API (hand-written client, no SDK) |
| Control plane | [Node.js](https://nodejs.org/) ≥ 24 with native TypeScript, [PostgreSQL](https://www.postgresql.org/) (`LISTEN/NOTIFY`), [Ajv](https://ajv.js.org/) |
| Admin interface | [React](https://react.dev/), [Chakra UI](https://chakra-ui.com/) v3, [TanStack Query](https://tanstack.com/query), [Vite](https://vite.dev/) |
| Embed page | TypeScript, Vite, server-sent events |
| Sessions | [gVisor](https://gvisor.dev/), [ttyd](https://github.com/tsl0922/ttyd), [Selkies](https://github.com/selkies-project/selkies) (LinuxServer images) |
| Design | IBM Plex, tokens kept in step with the Figma variables |
| Tests | `node --test`, [PGlite](https://pglite.dev/), [Vitest](https://vitest.dev/), Testing Library, `go test -race`, ShellCheck |
| Documentation | [Zensical](https://zensical.org), Mermaid |

---

## 📁 Project layout

```
apps/
  control-plane/   queue, embed page server, admin API, settings, metrics
  embed/           the embed page
  admin/           the admin interface
  node/            agent, gateway, certificates (Go), and ttyd
packages/tokens/   design tokens and fonts, shared by the embed page and the admin
schema/            the configuration's JSON Schema and its shared test fixtures
deploy/            dev stack, and production examples for a node and a control plane
examples/          a sample terminal project and a sample desktop project
scripts/           end-to-end tests, image checks, schema sync
docs/              the documentation (Zensical)
```

---

## 🧪 Tests and continuous integration

| Job | What it does |
|---|---|
| Node (Go) | `gofmt`, `go vet`, `go test -race` |
| Control plane | Type checks, then the tests against PGlite and against PostgreSQL |
| Embed page, Admin UI | Type checks, tests, build, and a size budget |
| Shell scripts | ShellCheck |
| Images | Builds every image for amd64 and arm64 |
| End-to-end (dev profile) | The whole stack: the example images against the contract, terminals, queue, SSE, limits, mutual TLS, admin, metrics, gateway restart, subdomain routing |
| End-to-end (strict + gVisor) | The production layout from the published compose files, sessions under gVisor |
| End-to-end (single-host + rootless) | The single-host guide, followed by a script on a rootless daemon |
| Publish | Pushes the images to `ghcr.io` once everything above passes |

Every command is in [Contributing](https://akinator31.github.io/Tryout/contributing/).

---

## 📚 Documentation

The documentation is published at **<https://akinator31.github.io/Tryout/>**:

| | |
|---|---|
| [Local quickstart](https://akinator31.github.io/Tryout/quickstart/) | run and test the stack |
| [Architecture](https://akinator31.github.io/Tryout/architecture/) | every component, the queue and the session lifecycle |
| [Production deployment](https://akinator31.github.io/Tryout/deployment/) | nodes and the control plane from the published images |
| [Single-host](https://akinator31.github.io/Tryout/single-host/), [VM node](https://akinator31.github.io/Tryout/vm-node/), [GPU](https://akinator31.github.io/Tryout/gpu/) | more ways to run nodes |
| [Configuration](https://akinator31.github.io/Tryout/configuration/) | every setting, the admin interface and its API |
| [Project images](https://akinator31.github.io/Tryout/project-images/), [Packaging](https://akinator31.github.io/Tryout/packaging/) | the image contract, with examples |
| [Public exposure](https://akinator31.github.io/Tryout/exposure/) | tunnels, reverse proxies, subdomains, iframes |
| [Performance](https://akinator31.github.io/Tryout/performance/) | measured costs and node sizing |
| [Security](SECURITY.md) | threat model, node profiles, reporting vulnerabilities |
| [Roadmap](https://akinator31.github.io/Tryout/roadmap/) | what is done and what comes next |

To preview it locally: `zensical serve`.

---

## 🤝 Contributing

Issues and pull requests are welcome. Commits follow
[Conventional Commits](https://www.conventionalcommits.org/), and a change that affects behaviour
updates its documentation in the same pull request. See
[Contributing](https://akinator31.github.io/Tryout/contributing/) for the conventions and the local
checks.

---

## 📄 License

[AGPL-3.0-or-later](LICENSE).

<div align="center">
<br>
<img src="docs/assets/logo.svg" alt="Tryout" height="28">
</div>
