package gateway

import (
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// TestKeysPage checks that the gateway answers the key page of a session
// itself, in both routing modes, with a policy that runs its script only.
func TestKeysPage(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("the session must not see %s", r.URL.Path)
	}))
	defer up.Close()

	byPath, id := newTestGateway(t, up, false)
	byHost, _ := newHostGateway(t, up, false)
	for mode, rec := range map[string]*httptest.ResponseRecorder{
		"path": serveHost(byPath, "node.example", "/s/"+id+"/.tryout/keys"),
		"host": serveHost(byHost, id+".sbx.example.org", "/.tryout/keys"),
	} {
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), "<script>"+keysScript+"</script>") {
			t.Errorf("%s: code=%d body=%q", mode, rec.Code, rec.Body.String())
		}
		csp := rec.Header().Values("Content-Security-Policy")
		want := []string{"default-src 'none'; script-src " + hashSource(keysScript), "frame-ancestors https://portfolio.example"}
		if !slices.Equal(csp, want) {
			t.Errorf("%s: CSP %q want %q", mode, csp, want)
		}
		if rec.Header().Get("Referrer-Policy") != "no-referrer" || rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: headers %v", mode, rec.Header())
		}
	}
}

// TestKeysPageNeedsASession checks that the key page is as hidden as the
// session it belongs to, and read-only.
func TestKeysPageNeedsASession(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "session") }))
	defer up.Close()
	byPath, id := newTestGateway(t, up, false)
	byHost, _ := newHostGateway(t, up, false)
	unknown := strings.Repeat("b", 26)

	for name, rec := range map[string]*httptest.ResponseRecorder{
		"unknown session by path": serveHost(byPath, "node.example", "/s/"+unknown+"/.tryout/keys"),
		"unknown session by host": serveHost(byHost, unknown+".sbx.example.org", "/.tryout/keys"),
		"no session":              serveHost(byPath, "node.example", "/.tryout/keys"),
	} {
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: got %d want 404", name, rec.Code)
		}
	}

	rec := httptest.NewRecorder()
	byPath.public(rec, httptest.NewRequest("POST", "/s/"+id+"/.tryout/keys", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST: got %d want 405", rec.Code)
	}
	if rec := serveHost(byPath, "node.example", "/s/"+id+"/.tryout/other"); rec.Body.String() != "session" {
		t.Errorf("other paths belong to the session, got %q", rec.Body.String())
	}
}
