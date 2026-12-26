package gateway

import (
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"io"
	"net/http"
)

// keysPath is the only path of a session that the gateway answers itself: the
// key page. The embed page frames it next to the session to press the keys a
// portfolio sends, such as those of an on-screen pad. A browser lets a page
// press keys in another one of the same origin only, and nothing else of
// Tryout is on the origin of a session.
const keysPath = "/.tryout/keys"

//go:embed keys.js
var keysScript string

// keysPage is the script and nothing else; keysPolicy lets it run and load nothing.
var (
	keysPage   = "<!doctype html>\n<meta charset=\"utf-8\">\n<title>Keys</title>\n<script>" + keysScript + "</script>\n"
	keysPolicy = "default-src 'none'; script-src " + hashSource(keysScript)
)

// hashSource returns the CSP source that allows one inline script.
func hashSource(script string) string {
	sum := sha256.Sum256([]byte(script))
	return "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
}

// serveKeys answers the key page. The caller has checked the session: like
// the rest of it, the page exists only for who knows its URL.
func (g *Gateway) serveKeys(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", keysPolicy+"; frame-ancestors "+g.frameAncestors)
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	io.WriteString(w, keysPage)
}
