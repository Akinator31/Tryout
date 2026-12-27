package gateway

import (
	"net"
	"net/http"
	"strings"
)

// publicByHost serves the sessions at the root of <id>.<session domain>, and
// /healthz on any other host; everything else is a 404. On a session host
// every path is the session's, /healthz included, but the key page. The host
// is the only credential.
func (g *Gateway) publicByHost(w http.ResponseWriter, r *http.Request) {
	id, ok := g.sessionFromHost(r.Host)
	if !ok {
		g.serveNodeHost(w, r)
		return
	}

	e, ok := g.lookup(id)
	if !ok {
		http.Error(w, "unknown or expired session", http.StatusNotFound)
		return
	}
	if r.URL.Path == keysPath {
		g.serveKeys(w, r)
		return
	}
	e.proxy.ServeHTTP(w, r)
}

// serveNodeHost answers a host that names no session: /healthz, else a 404.
func (g *Gateway) serveNodeHost(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/healthz" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	http.NotFound(w, r)
}

// sessionFromHost returns the session id of a host of the form
// <id>.<session domain>, compared in lowercase and without its port. A deeper
// label, another domain or a malformed id names no session.
func (g *Gateway) sessionFromHost(host string) (string, bool) {
	host = strings.ToLower(withoutPort(host))

	id, ok := strings.CutSuffix(host, "."+g.sessionDomain)
	if !ok || !idRe.MatchString(id) {
		return "", false
	}
	return id, true
}

// withoutPort drops the port of a Host header, if it has one.
func withoutPort(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		return h
	}
	return host
}
