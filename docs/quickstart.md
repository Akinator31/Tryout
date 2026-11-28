# Local quickstart

This guide runs the whole stack on one machine with the `dev` profile, which gives **no security
guarantee**. It is for development and evaluation, not for exposure to the Internet. To deploy
Tryout for real visitors, follow [Production deployment](deployment.md).

## Requirements

- Docker Engine 26 or newer with Compose 2.23 or newer, or a recent Docker Desktop: the dev
  compose file mounts volume sub-directories (`subpath`).
- Node.js 24 or newer, for the end-to-end tests.
- Go 1.24 or newer, for the node's unit tests.

## Run

```bash
docker build -t tryout-example/cli-hello:dev examples/cli-hello
docker build -t tryout-example/desktop-hello:dev examples/desktop-hello
cp deploy/.env.example deploy/.env
docker compose -f deploy/compose.dev.yaml up -d --build
```

Then open <http://localhost:3000/demo>. The page simulates a portfolio: each "Try it" button
opens an iframe to `/embed/<project>`.

| Service | Address | Role |
|---|---|---|
| control plane | `localhost:3000` | queue and embed page |
| control plane admin | `127.0.0.1:9090` | admin interface (`/admin/`), admin API and `/metrics` |
| gateway | `localhost:8080` | public proxy for sessions (`/s/<id>/`) |
| agent | `127.0.0.1:7000` (mutual TLS) | creates and destroys sessions |
| postgres | internal network only | control plane state (queue, sessions) |

The demo serves two sample projects: `cli-hello`, a terminal, and `desktop-hello`, Mousepad on a
streamed desktop. Building `desktop-hello` downloads its LinuxServer base image, about 900 MB.

To open the admin interface at <http://localhost:9090/admin/>, create an account first; the
password is asked without echo:

```bash
docker compose -f deploy/compose.dev.yaml exec control-plane node apps/control-plane/src/cli.ts create-user admin
```

Two one-shot services, `pki-ca` and `pki-node`, create the mutual TLS certificates between the
control plane and the agent in the `pki` volume on the first start, and reuse them afterwards
(see [Certificates](certificates.md)). `down -v` removes them.

### Subdomain routing

A second node, `local-sub`, serves its sessions at `http://<id>.localhost:8081/`
([subdomain routing](exposure.md#subdomain-routing)), for the project `cli-hello-sub`. Both
nodes use your Docker daemon, and an agent manages every session of its daemon, so run one
agent at a time:

```bash
docker compose -f deploy/compose.dev.yaml stop agent
docker compose -f deploy/compose.dev.yaml --profile subdomain up -d --build agent-sub gateway-sub
```

Browsers resolve `*.localhost` to your machine. Until the profile runs, the admin shows
`local-sub` as unreachable and `cli-hello-sub` visitors wait.

## Test

```bash
node scripts/e2e/cli.ts      # queue → gateway → ttyd WebSocket → commands
node scripts/e2e/queue.ts    # session cap, promotion, heartbeat loss
node scripts/e2e/sse.ts      # pushed promotion, stream as heartbeat, stream end
node scripts/e2e/mtls.ts     # the agent refuses every client but the control plane
node scripts/e2e/metrics.ts  # node health and metrics on the admin listener
node scripts/e2e/admin.ts    # admin accounts, settings and sessions API, admin interface served
node scripts/e2e/limits.ts   # per-IP limits on tickets and event streams
node scripts/e2e/reattach.ts http://localhost:3000 cli-hello -- \
  docker compose -f deploy/compose.dev.yaml up -d --force-recreate --no-deps gateway
                             # a session survives the gateway being recreated
node scripts/e2e/subdomain.ts # with the subdomain profile: sessions at <id>.localhost, 404s, dry run
scripts/e2e/deploy.sh        # the production layout with gVisor; Docker Desktop: see the script
(cd apps/node && go test ./...)
(cd apps/control-plane && npm ci && npm run typecheck && npm test)
(cd apps/embed && npm ci && npm run typecheck && npm test)
(cd apps/admin && npm ci && npm run typecheck && npm test)
```

## Stop

```bash
docker compose -f deploy/compose.dev.yaml --profile subdomain down -v
```

The agent removes sessions still running the next time it starts. To clean them up right away:

```bash
docker rm -f $(docker ps -aq --filter label=tryout.session)
docker network rm $(docker network ls -q --filter label=tryout.session)
```

## Docker Desktop

Docker Desktop's socket is owned by `root:root` inside its VM, so the dev compose file runs the
agent as root (`AGENT_USER=0`). With a native daemon, set `AGENT_USER` to your uid and
`DOCKER_GID` to the socket's group (`stat -c %g /var/run/docker.sock`).
