// Package review parses a Libby timeline export and computes year-in-review stats.
package review

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Export is the top level of a Libby "libbytimeline" JSON export.
type Export struct {
	Version  int     `json:"version"`
	Timeline []Event `json:"timeline"`
}

// Event is a single timeline entry (borrow, hold, return, ...).
type Event struct {
	Cover struct {
		URL    string `json:"url"`
		Color  string `json:"color"`
		Format string `json:"format"`
	} `json:"cover"`
	Title struct {
		Text    string `json:"text"`
		URL     string `json:"url"`
		TitleID string `json:"titleId"`
	} `json:"title"`
	Author    string `json:"author"`
	Publisher string `json:"publisher"`
	ISBN      string `json:"isbn"`
	Timestamp int64  `json:"timestamp"` // unix millis
	Activity  string `json:"activity"`
	Details   string `json:"details"`
	Library   struct {
		Text string `json:"text"`
		Key  string `json:"key"`
	} `json:"library"`
}

// Time returns the event time in the local zone.
func (e Event) Time() time.Time { return time.UnixMilli(e.Timestamp).Local() }

// Parse decodes a Libby export.
func Parse(data []byte) (*Export, error) {
	var ex Export
	if err := json.Unmarshal(data, &ex); err != nil {
		return nil, fmt.Errorf("not a Libby timeline export: %w", err)
	}
	if len(ex.Timeline) == 0 {
		return nil, fmt.Errorf("export has no timeline entries")
	}
	return &ex, nil
}

// Years returns the years present in the export, newest first.
func (ex *Export) Years() []int {
	seen := map[int]bool{}
	for _, e := range ex.Timeline {
		seen[e.Time().Year()] = true
	}
	years := make([]int, 0, len(seen))
	for y := range seen {
		years = append(years, y)
	}
	sort.Sort(sort.Reverse(sort.IntSlice(years)))
	return years
}

// Book is a distinct title borrowed during the year.
type Book struct {
	Title    string `json:"title"`
	Author   string `json:"author"`
	CoverURL string `json:"coverUrl"`
	Color    string `json:"color"`
	Format   string `json:"format"`
	URL      string `json:"url"`
	Borrows  int    `json:"borrows"`
	First    int64  `json:"first"` // unix millis of first borrow in the year
}

// Count is a name with a tally.
type Count struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// Stats is the year-in-review summary.
type Stats struct {
	Year         int     `json:"year"`
	Years        []int   `json:"years"`
	Books        []Book  `json:"books"` // distinct titles, most-borrowed then earliest first
	TotalBorrows int     `json:"totalBorrows"`
	Holds        int     `json:"holds"`
	Returns      int     `json:"returns"`
	Audiobooks   int     `json:"audiobooks"`
	Ebooks       int     `json:"ebooks"`
	Months       [12]int `json:"months"` // borrows per month, Jan..Dec
	TopMonth     string  `json:"topMonth"`
	TopAuthors   []Count `json:"topAuthors"`
	TopPublisher []Count `json:"topPublishers"`
	Libraries    []Count `json:"libraries"`
	Rereads      []Book  `json:"rereads"` // titles borrowed more than once this year
}

// ForYear computes stats for a single calendar year (local time).
func (ex *Export) ForYear(year int) Stats {
	s := Stats{Year: year, Years: ex.Years()}
	books := map[string]*Book{}
	authors := map[string]int{}
	publishers := map[string]int{}
	libraries := map[string]int{}

	for _, e := range ex.Timeline {
		t := e.Time()
		if t.Year() != year {
			continue
		}
		switch e.Activity {
		case "Placed on hold":
			s.Holds++
			continue
		case "Returned":
			s.Returns++
			continue
		case "Borrowed":
		default:
			continue
		}

		s.TotalBorrows++
		s.Months[t.Month()-1]++
		if e.Library.Text != "" {
			libraries[e.Library.Text]++
		}

		key := e.Title.TitleID
		if key == "" {
			key = e.Title.Text + "|" + e.Author
		}
		b, ok := books[key]
		if !ok {
			b = &Book{
				Title:    e.Title.Text,
				Author:   e.Author,
				CoverURL: e.Cover.URL,
				Color:    e.Cover.Color,
				Format:   e.Cover.Format,
				URL:      e.Title.URL,
				First:    e.Timestamp,
			}
			books[key] = b
			switch e.Cover.Format {
			case "audiobook":
				s.Audiobooks++
			case "ebook":
				s.Ebooks++
			}
			for _, a := range SplitAuthors(e.Author) {
				authors[a]++
			}
			if e.Publisher != "" {
				publishers[e.Publisher]++
			}
		}
		b.Borrows++
		if e.Timestamp < b.First {
			b.First = e.Timestamp
		}
	}

	for _, b := range books {
		s.Books = append(s.Books, *b)
		if b.Borrows > 1 {
			s.Rereads = append(s.Rereads, *b)
		}
	}
	byBorrowsThenDate := func(list []Book) func(i, j int) bool {
		return func(i, j int) bool {
			if list[i].Borrows != list[j].Borrows {
				return list[i].Borrows > list[j].Borrows
			}
			return list[i].First < list[j].First
		}
	}
	sort.Slice(s.Books, byBorrowsThenDate(s.Books))
	sort.Slice(s.Rereads, byBorrowsThenDate(s.Rereads))

	s.TopAuthors = top(authors, 5)
	s.TopPublisher = top(publishers, 5)
	s.Libraries = top(libraries, 0)

	best := -1
	for i, n := range s.Months {
		if n > 0 && (best < 0 || n > s.Months[best]) {
			best = i
		}
	}
	if best >= 0 {
		s.TopMonth = time.Month(best + 1).String()
	}
	return s
}

// SplitAuthors splits Libby's comma-separated author list.
func SplitAuthors(s string) []string {
	var out []string
	for _, a := range strings.Split(s, ",") {
		if a = strings.TrimSpace(a); a != "" {
			out = append(out, a)
		}
	}
	return out
}

// top returns the n highest counts (all when n <= 0), ties broken by name.
func top(m map[string]int, n int) []Count {
	out := make([]Count, 0, len(m))
	for k, v := range m {
		out = append(out, Count{k, v})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Name < out[j].Name
	})
	if n > 0 && len(out) > n {
		out = out[:n]
	}
	return out
}
