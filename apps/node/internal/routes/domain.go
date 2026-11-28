package routes

import (
	"fmt"
	"regexp"
	"strings"
)

// domainRe matches a DNS name: dot-separated labels of letters, digits and
// inner hyphens, with no trailing dot.
var domainRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$`)

// ParseSessionDomain reads SESSION_DOMAIN, which the agent and the gateway
// must share: empty keeps path routing (/s/<id>/), a DNS name such as
// sbx.example.org serves each session at the root of <id>.sbx.example.org.
// The name is made lowercase, as the gateway compares hosts in lowercase.
func ParseSessionDomain(v string) (string, error) {
	d := strings.ToLower(v)
	if d != "" && !domainRe.MatchString(d) {
		return "", fmt.Errorf("SESSION_DOMAIN %q: want a DNS name such as sbx.example.org, without scheme, port or leading dot", v)
	}
	return d, nil
}
