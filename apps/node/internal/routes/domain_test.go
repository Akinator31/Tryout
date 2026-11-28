package routes

import "testing"

// TestParseSessionDomain checks that SESSION_DOMAIN is a bare DNS name, made
// lowercase, and that an empty value keeps path routing.
func TestParseSessionDomain(t *testing.T) {
	for in, want := range map[string]string{
		"":                "",
		"sbx.example.org": "sbx.example.org",
		"SBX.Example.org": "sbx.example.org",
		"localhost":       "localhost",
	} {
		got, err := ParseSessionDomain(in)
		if err != nil || got != want {
			t.Errorf("%q: got %q, %v; want %q", in, got, err, want)
		}
	}

	for _, bad := range []string{
		"https://sbx.example.org",
		"sbx.example.org:8080",
		".sbx.example.org",
		"sbx.example.org.",
		"*.sbx.example.org",
		"sbx..example.org",
		"sbx.example.org/s",
		"-sbx.example.org",
	} {
		if _, err := ParseSessionDomain(bad); err == nil {
			t.Errorf("%q: accepted", bad)
		}
	}
}
