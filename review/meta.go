package review

import (
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
)

// MetaBatchSize is how many titles are requested per OverDrive bulk call.
const MetaBatchSize = 50

// TitleMeta is catalog data the export doesn't include.
type TitleMeta struct {
	Narrators []string `json:"narrators,omitempty"`
	Minutes   int      `json:"minutes,omitempty"` // audiobook running time
	Pages     int      `json:"pages,omitempty"`   // ebook page count
}

// Meta is TitleMeta keyed by titleId.
type Meta map[string]TitleMeta

// TitleIDs returns every borrowed titleId in the export, sorted.
func (ex *Export) TitleIDs() []string {
	seen := map[string]bool{}
	for _, e := range ex.Timeline {
		if e.Activity == Borrowed && e.Title.TitleID != "" {
			seen[e.Title.TitleID] = true
		}
	}
	ids := make([]string, 0, len(seen))
	for id := range seen {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// MetaURLs returns OverDrive "thunder" bulk media URLs (the public catalog API
// Libby itself uses, which allows cross-origin requests) covering ids.
func MetaURLs(ids []string) []string {
	var urls []string
	for i := 0; i < len(ids); i += MetaBatchSize {
		j := min(i+MetaBatchSize, len(ids))
		urls = append(urls, "https://thunder.api.overdrive.com/v2/media/bulk?titleIds="+strings.Join(ids[i:j], ","))
	}
	return urls
}

// LibraryMetaURLs returns library-scoped bulk media URLs for borrowed
// audiobooks that m has no running time for. The general catalog lists no
// formats (so no duration) for some titles, often ones no longer sold, but the
// library they were borrowed from may still have them. Each title is looked up
// at the library of its latest borrow.
func (ex *Export) LibraryMetaURLs(m Meta) []string {
	type borrow struct {
		lib string
		at  int64
	}
	latest := map[string]borrow{}
	for _, e := range ex.Timeline {
		id := e.Title.TitleID
		if e.Activity != Borrowed || e.Cover.Format != "audiobook" || id == "" || e.Library.Key == "" || m[id].Minutes > 0 {
			continue
		}
		if b, ok := latest[id]; !ok || e.Timestamp > b.at {
			latest[id] = borrow{e.Library.Key, e.Timestamp}
		}
	}
	byLib := map[string][]string{}
	for id, b := range latest {
		byLib[b.lib] = append(byLib[b.lib], id)
	}
	libs := make([]string, 0, len(byLib))
	for k := range byLib {
		libs = append(libs, k)
	}
	sort.Strings(libs)
	var urls []string
	for _, lib := range libs {
		ids := byLib[lib]
		sort.Strings(ids)
		for i := 0; i < len(ids); i += MetaBatchSize {
			j := min(i+MetaBatchSize, len(ids))
			urls = append(urls, "https://thunder.api.overdrive.com/v2/libraries/"+url.PathEscape(lib)+"/media/bulk?titleIds="+strings.Join(ids[i:j], ","))
		}
	}
	return urls
}

// ParseMeta reads a bulk media response into m: narrators and, for
// audiobooks, the running time.
func ParseMeta(data []byte, m Meta) error {
	var items []struct {
		ID       string `json:"id"`
		Creators []struct {
			Name string `json:"name"`
			Role string `json:"role"`
		} `json:"creators"`
		Formats []struct {
			ID       string `json:"id"`
			Duration string `json:"duration"`
		} `json:"formats"`
	}
	if err := json.Unmarshal(data, &items); err != nil {
		return fmt.Errorf("unexpected catalog response: %w", err)
	}
	for _, it := range items {
		tm := m[it.ID]
		var narrators []string
		for _, c := range it.Creators {
			if c.Role == "Narrator" && c.Name != "" {
				narrators = append(narrators, c.Name)
			}
		}
		if len(narrators) > 0 { // a later, library-scoped response may omit creators
			tm.Narrators = narrators
		}
		// Formats of one title (OverDrive, MP3) differ by seconds; take the longest.
		for _, f := range it.Formats {
			if strings.HasPrefix(f.ID, "audiobook") {
				tm.Minutes = max(tm.Minutes, ParseDuration(f.Duration))
			}
		}
		m[it.ID] = tm
	}
	return nil
}

// ParseDuration converts "HH:MM:SS" or "HH:MM" to whole minutes (0 if invalid).
func ParseDuration(s string) int {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0
	}
	var n [3]int
	for i, p := range parts {
		v, err := strconv.Atoi(p)
		if err != nil || v < 0 {
			return 0
		}
		n[i] = v
	}
	secs := n[0]*3600 + n[1]*60
	if len(parts) == 3 {
		secs += n[2]
	}
	return (secs + 30) / 60
}

// EbookRef identifies an ebook whose page count should be looked up.
type EbookRef struct {
	TitleID string
	ISBN    string
	Title   string
	Author  string
}

// Ebooks returns each distinct borrowed ebook that has a titleId.
func (ex *Export) Ebooks() []EbookRef {
	seen := map[string]bool{}
	var out []EbookRef
	for _, e := range ex.Timeline {
		id := e.Title.TitleID
		if e.Activity != Borrowed || e.Cover.Format != "ebook" || id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, EbookRef{TitleID: id, ISBN: e.ISBN, Title: e.Title.Text, Author: e.Author})
	}
	return out
}

const openLibrarySearch = "https://openlibrary.org/search.json?fields=number_of_pages_median&limit=1&"

// PagesURLs returns Open Library search URLs to try in order: by ISBN when
// there is one, then by title and first author. Open Library reports the
// median page count across a work's editions, which is close to the print
// length; ebooks don't have a fixed page count of their own.
func PagesURLs(b EbookRef) []string {
	var urls []string
	if b.ISBN != "" {
		urls = append(urls, openLibrarySearch+url.Values{"isbn": {b.ISBN}}.Encode())
	}
	q := url.Values{"title": {b.Title}}
	if a := SplitAuthors(b.Author); len(a) > 0 {
		q.Set("author", a[0])
	}
	return append(urls, openLibrarySearch+q.Encode())
}

// ParsePages reads an Open Library search response; 0 means not found.
func ParsePages(data []byte) (int, error) {
	var r struct {
		Docs []struct {
			Pages int `json:"number_of_pages_median"`
		} `json:"docs"`
	}
	if err := json.Unmarshal(data, &r); err != nil {
		return 0, fmt.Errorf("unexpected Open Library response: %w", err)
	}
	if len(r.Docs) == 0 {
		return 0, nil
	}
	return r.Docs[0].Pages, nil
}

// SetMeta attaches catalog data used for narrators and lengths.
func (ex *Export) SetMeta(m Meta) { ex.meta = m }
