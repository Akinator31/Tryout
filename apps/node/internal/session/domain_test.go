package session

import (
	"slices"
	"testing"
	"time"
)

// subdomainPolicy is testPolicy on a node that routes by host.
func subdomainPolicy() Policy {
	p := testPolicy("strict", false)
	p.SessionDomain = "sbx.example.org"
	return p
}

// TestSubdomainServesAtTheRoot checks that a node with a session domain gives
// its sessions the root as base path: SUBFOLDER=/ for Selkies, "/" in
// TRYOUT_BASE_PATH.
func TestSubdomainServesAtTheRoot(t *testing.T) {
	for _, kind := range []Kind{Terminal, Desktop} {
		r := validReq(kind)
		if err := r.validate(subdomainPolicy()); err != nil {
			t.Fatal(err)
		}

		m := envMap(r)
		if m["TRYOUT_BASE_PATH"] != "/" {
			t.Errorf("%s: TRYOUT_BASE_PATH=%q", kind, m["TRYOUT_BASE_PATH"])
		}
		if kind == Desktop && m["SUBFOLDER"] != "/" {
			t.Errorf("desktop: SUBFOLDER=%q", m["SUBFOLDER"])
		}
	}
}

// TestSubdomainTTYDHasNoBasePath checks that the agent's ttyd serves at the
// root on a node with a session domain.
func TestSubdomainTTYDHasNoBasePath(t *testing.T) {
	r := validReq(Terminal)
	if err := r.validate(subdomainPolicy()); err != nil {
		t.Fatal(err)
	}

	c, err := Spec(r, Image{Cmd: []string{"sh"}}, "net", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if slices.Contains(c.Cmd, "--base-path") {
		t.Errorf("ttyd options: %v", c.Cmd)
	}
}

// TestSubdomainAcceptsStripPrefix checks that strip_prefix stays valid on a
// node with a session domain, where it changes nothing.
func TestSubdomainAcceptsStripPrefix(t *testing.T) {
	r := validReq(Desktop)
	r.StripPrefix = true
	if err := r.validate(subdomainPolicy()); err != nil {
		t.Errorf("strip_prefix refused: %v", err)
	}
}
