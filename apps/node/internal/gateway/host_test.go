package gateway

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Akinator31/Tryout/apps/node/internal/routes"
)

// newHostGateway returns a gateway in subdomain mode for sbx.example.org,
// with a single session routed to upstream.
func newHostGateway(t *testing.T, upstream *httptest.Server, strip bool) (*Gateway, string) {
	t.Helper()

	g := New(Config{Token: "secret", FrameAncestors: "https://portfolio.example", SessionDomain: "sbx.example.org"})
	id := strings.Repeat("a", 26)
	p, err := g.newProxy(routes.Route{ID: id, Target: upstream.URL, StripPrefix: strip})
	if err != nil {
		t.Fatal(err)
	}

	g.routes[id] = entry{proxy: p}
	return g, id
}

// serveHost sends GET path with the given Host to the gateway's public handler.
func serveHost(g *Gateway, host, path string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", path, nil)
	req.Host = host
	rec := httptest.NewRecorder()

	g.public(rec, req)
	return rec
}

// TestHostRouting checks that a session host reaches its upstream with the
// path untouched, strip_prefix being a no-op, and with the public Host.
func TestHostRouting(t *testing.T) {
	var gotPath, gotHost string
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotHost = r.URL.Path, r.Host
		io.WriteString(w, "ok")
	}))
	defer up.Close()

	for _, strip := range []bool{false, true} {
		g, id := newHostGateway(t, up, strip)
		host := id + ".sbx.example.org"

		rec := serveHost(g, host, "/x")

		if rec.Code != 200 || gotPath != "/x" || gotHost != host {
			t.Errorf("strip=%v: code=%d path=%q host=%q", strip, rec.Code, gotPath, gotHost)
		}
	}
}

// TestHostRoutingNormalisesHost checks that the host is compared in
// lowercase and without its port.
func TestHostRoutingNormalisesHost(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer up.Close()
	g, id := newHostGateway(t, up, false)

	for _, host := range []string{
		id + ".sbx.example.org:8443",
		strings.ToUpper(id) + ".SBX.example.org",
	} {
		if rec := serveHost(g, host, "/"); rec.Code != 200 {
			t.Errorf("%s: got %d", host, rec.Code)
		}
	}
}

// TestHostRoutingRejectsEverythingElse checks that only <id>.<domain> hosts
// reach a session, that path routing is off, and that /healthz is served on
// other hosts only: on a session host it belongs to the session.
func TestHostRoutingRejectsEverythingElse(t *testing.T) {
	var gotPath string
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.WriteHeader(http.StatusTeapot)
	}))
	defer up.Close()
	g, id := newHostGateway(t, up, false)
	other := strings.Repeat("b", 26)

	cases := []struct {
		host, path string
		want       int
	}{
		{other + ".sbx.example.org", "/", http.StatusNotFound},      // unknown session
		{"short.sbx.example.org", "/", http.StatusNotFound},         // malformed id
		{"x." + id + ".sbx.example.org", "/", http.StatusNotFound},  // deeper label
		{id + ".sbx.example.org.evil", "/", http.StatusNotFound},    // other domain
		{id + "sbx.example.org", "/", http.StatusNotFound},          // no dot
		{id + ".sbx.example.org.", "/", http.StatusNotFound},        // trailing dot
		{"sbx.example.org", "/s/" + id + "/", http.StatusNotFound},  // no path routing
		{"node.example.org", "/s/" + id + "/", http.StatusNotFound}, // nor on any host
		{"sbx.example.org", "/healthz", http.StatusNoContent},
		{"127.0.0.1:8080", "/healthz", http.StatusNoContent},
		{id + ".sbx.example.org", "/healthz", http.StatusTeapot}, // the session's own
	}
	for _, tc := range cases {
		if rec := serveHost(g, tc.host, tc.path); rec.Code != tc.want {
			t.Errorf("%s%s: got %d want %d", tc.host, tc.path, rec.Code, tc.want)
		}
	}
	if gotPath != "/healthz" {
		t.Errorf("the session's /healthz must reach it, got %q", gotPath)
	}
}
