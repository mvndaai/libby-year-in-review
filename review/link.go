package review

import (
	"fmt"
	"net/url"
	"strings"
)

// LibbyHost is the only host share links are fetched from.
const LibbyHost = "share.libbyapp.com"

// CheckLink validates that s is a Libby timeline export share link and
// returns it normalized.
func CheckLink(s string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || u.Scheme != "https" || u.Host != LibbyHost || !strings.HasPrefix(u.Path, "/data/") {
		return "", fmt.Errorf("expected a link like https://%s/data/…/libbytimeline-all-all.json", LibbyHost)
	}
	u.Fragment = ""
	return u.String(), nil
}
