# Public exposure

Tryout manages **no DNS, no certificates and no tunnels**. It exposes two HTTP services, which
you publish with the tool of your choice: Cloudflare Tunnel, Traefik or Dokploy, Caddy, or a
plain port forward.

| Service | Expose? | Note |
|---|---|---|
| control plane (`:3000`) | yes | serves the embed page and the queue API |
| gateway of each node (`:8080`) | yes | serves sessions, by path or by subdomain |
| agent (`:7000`) | **no** | private network, VPN or tunnel to the control plane, carrying TLS end to end: the agent requires a client certificate ([Certificates](certificates.md)) |

## Event stream

The embed page receives queue updates over server-sent events
(`/api/tickets/<ticket>/events`), a long-lived HTTP response.

- **Serve the control plane over HTTP/2** at your proxy. Browsers allow only six HTTP/1.1
  connections per origin, so a page with several embeds of the same control plane would stall.
- **Do not buffer** these responses. The control plane sends `X-Accel-Buffering: no`, which
  nginx honours. Other proxies may need their own setting.
- The server sends a message every 10 s, which keeps the stream alive under the idle timeouts
  of common proxies and tunnels (often about 100 s).

## Client address

The control plane limits tickets and event streams per visitor IP address
([Configuration](configuration.md#per-ip-limits)). Behind a proxy or a tunnel, the connection
comes from the proxy, so tell the control plane which proxies to believe:

- list their addresses in `client_ip.trusted_proxies`. Only a listed peer's `X-Forwarded-For`
  is read, from the right, skipping the other listed proxies;
- if your proxy puts the client's address in a header of its own, name it in `client_ip.header`
  (`CF-Connecting-IP` for Cloudflare, `X-Real-IP` for many nginx setups);
- make sure the control plane is reachable **only** through those proxies. Otherwise a client
  that connects from an address inside a trusted block could set the header itself.

Rate limiting raw requests at the proxy remains a useful complement, against floods that never
reach a limit counted by tickets.

## Path routing (default)

A session is served under `https://<node-host>/s/<id>/`. You need **one hostname and one
certificate per node**. A single subdomain level is enough, which most providers' free
certificates cover.

```yaml
public_url: https://sbx-gui.example.dev/s/{session}/
```

Every session of the node shares one browser origin. The gateway strips cookies and service
worker headers so that one session cannot reach into another through the browser, but sessions
still share the origin's storage (`localStorage`, IndexedDB).

## Subdomain routing

A node with `SESSION_DOMAIN` serves each session at the root of its own host,
`https://<id>.<SESSION_DOMAIN>/`. Each session gets **its own origin**: its storage, its service
workers and its permissions are its own, and an application that only works at the root of a
host runs unchanged.

1. Choose a domain for the node's sessions, such as `sbx.example.org`, under a
   [domain used for nothing but Tryout](#use-a-dedicated-domain-for-sessions).
2. Point **wildcard DNS** `*.sbx.example.org` at the node's proxy or tunnel.
3. Get a **wildcard certificate** for `*.sbx.example.org`. Certificate authorities issue those
   through the DNS-01 challenge only, so your proxy needs API access to your DNS provider; a
   tunnel or proxy service that terminates TLS for you may cover it instead. A wildcard covers
   one level: `*.sbx.example.org` does not cover `<id>.gui.sbx.example.org`.
4. Make the proxy forward every `*.sbx.example.org` host to the gateway, **keeping the `Host`
   header**: the gateway reads the session from it. WebSockets must pass too.
5. Set `SESSION_DOMAIN=sbx.example.org` on the agent **and** the gateway (`deploy/node/.env`),
   and the node's `public_url` in the settings:

   ```yaml
   public_url: https://{session}.sbx.example.org/
   probe_address: 10.0.50.10:8080   # optional: see below
   ```

A node routes one way only. With `SESSION_DOMAIN`, `/s/<id>/` answers `404` on every host, since
serving it as well would put sessions on a shared origin again. Anything but
`<26 characters>.<SESSION_DOMAIN>` (compared in lowercase, without the port) answers `404`;
`/healthz` answers on any other host, such as the bare domain, and belongs to the session on a
session host.

The control plane checks the node's `public_url` (host `{session}.<SESSION_DOMAIN>`, no path)
against the `session_domain` its agent reports:
a node whose `public_url` does not match is down, with the reason in the admin's Nodes page and
the logs, and the settings dry run refuses it.

The control plane checks that a new session answers before it hands out its URL. If it cannot
resolve `<id>.sbx.example.org`, or should not go through the public proxy, set `probe_address`
to the gateway's address: the control plane connects there and keeps the session's host in the
`Host` header and for TLS. A `probe_url` still works when the control plane can resolve the
session hosts.

Sessions of one domain are still the **same site** for browsers, unless the domain is listed on
the [Public Suffix List](https://publicsuffix.org/), which Tryout does not require: a session
could set a cookie for `sbx.example.org` that its siblings' requests would carry. The gateway
therefore keeps its full hardening in both modes: no cookies in either direction, no service
worker scope header, `no-referrer`, enforced `frame-ancestors`.

### Several nodes

Give each node a subdomain of its own under one sessions domain, so that session hosts read
`<id>.<node>.sbx.example.org`:

| Node | `SESSION_DOMAIN` | `public_url` |
|---|---|---|
| `gui-1` | `gui-1.sbx.example.org` | `https://{session}.gui-1.sbx.example.org/` |
| `cli-1` | `cli-1.sbx.example.org` | `https://{session}.cli-1.sbx.example.org/` |

Each node then needs its own wildcard DNS record and its own wildcard certificate
(`*.gui-1.sbx.example.org`), since a wildcard covers one level only; a certificate may list
several of them. Adding a node means adding its record, its certificate name and its proxy
or tunnel route, along with its agent certificate.

A single wildcard shared by all nodes, such as `<id>.sbx.example.org`, would need a router in
front of the nodes that knows which node holds each session. Tryout has no such component:
nodes stay independent, each reached at its own name.

## Use a dedicated domain for sessions

A visitor fully controls what their session serves, and can serve their own HTML page from the
session URL. Host sessions on a **domain used for nothing but Tryout**, to prevent phishing in
your name and cookies being set on your main domain.

## Example: Cloudflare Tunnel

- Run one `cloudflared` per node, **on the host**, never inside a session. It only makes outbound
  connections, so no port needs to be opened.
- Map one public hostname per node to `http://localhost:8080` (the gateway).
- For the control plane, set `client_ip.header: CF-Connecting-IP` and list the address
  `cloudflared` connects from (often `127.0.0.1` or its container network) in
  `client_ip.trusted_proxies`.
- WebSockets work out of the box.
- Check your plan's terms regarding continuous video streaming (desktop sessions).

## Iframes

- `embed_frame_ancestors` (control plane): the origins of your portfolios.
- `FRAME_ANCESTORS` (gateway): the control plane's origin **and** the origins of your portfolios,
  space-separated. Browsers check `frame-ancestors` against every ancestor of a frame, and the
  session iframe is nested inside the embed page, itself inside the portfolio. For the admin's
  project preview, add the admin's origin to both lists.
- Set the `allow` attribute on the portfolio's iframe: `clipboard-read; clipboard-write;
  autoplay; fullscreen; keyboard-map`.

### Send keys to a session

A phone has no arrow keys. A portfolio can draw its own pad around the iframe and send what it
presses to the embed page, which hands it to the session, terminal or desktop:

```js
const embed = document.querySelector("iframe");
const press = (code, down) =>
  embed.contentWindow.postMessage({ tryout: "key", code, down }, "https://tryout.example.org");

press("Space", true);   // pressed
press("Space", false);  // released
```

`code` is a [`KeyboardEvent.code`](https://developer.mozilla.org/docs/Web/API/KeyboardEvent/code)
read on a US keyboard: the arrows, `KeyA` to `KeyZ`, `Digit0` to `Digit9`, `Space`, `Enter`,
`Escape`, `Tab`, `Backspace` and `ShiftLeft`. Anything else is ignored, and so is every key sent
while no session is open. A held key repeats like that of a keyboard, so send a release for every
press.

The session's page receives keyboard events made by a script. A terminal and a streamed desktop act
on them; an image that serves its own page must read `keydown` itself, since a browser types nothing
in a text field for such events.

Only the page that frames the embed page can send keys, so `embed_frame_ancestors` decides who
may. The gateway answers `.tryout/keys` under each session's address itself, with the page that
presses the keys: that path never reaches a project's image.
