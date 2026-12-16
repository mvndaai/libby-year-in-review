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

	meta Meta // filled by SetMeta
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

// Activities in the export that matter here. A hold only counts toward the
// wait before the borrow it led to.
const (
	Borrowed   = "Borrowed"
	Returned   = "Returned"
	PlacedHold = "Placed on hold"
)

// Time returns the event time in the local zone.
func (e Event) Time() time.Time { return time.UnixMilli(e.Timestamp).Local() }

// Key identifies the title an event belongs to. The titleId is always present
// and is the same for every event of a title; ISBN is missing on some entries.
func (e Event) Key() string {
	switch {
	case e.Title.TitleID != "":
		return e.Title.TitleID
	case e.ISBN != "":
		return "isbn:" + e.ISBN
	default:
		return e.Title.Text + "|" + e.Author
	}
}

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

// Years returns the years with at least one borrow, newest first.
func (ex *Export) Years() []int {
	seen := map[int]bool{}
	for _, e := range ex.Timeline {
		if e.Activity == Borrowed {
			seen[e.Time().Year()] = true
		}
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
	Key       string   `json:"key"` // stable id, see Event.Key
	TitleID   string   `json:"titleId"`
	ISBN      string   `json:"isbn,omitempty"`
	Title     string   `json:"title"`
	Author    string   `json:"author"`
	Narrators []string `json:"narrators,omitempty"`
	CoverURL  string   `json:"coverUrl"`
	Color     string   `json:"color"`
	Format    string   `json:"format"`
	URL       string   `json:"url"`
	Borrows   int      `json:"borrows"`
	First     int64    `json:"first"` // unix millis of first borrow in the year
	Last      int64    `json:"last"`  // unix millis of the latest borrow or return
	Loans     []Loan   `json:"loans"`
	Minutes   int      `json:"minutes,omitempty"` // audiobook length, from the catalog
	Pages     int      `json:"pages,omitempty"`   // ebook page count, from Open Library
}

// Count is a name with a tally.
type Count struct {
	Name    string `json:"name"`
	Count   int    `json:"count"`
	Minutes int    `json:"minutes,omitempty"` // narrators: total audiobook length
}

// Finish is a book that was returned, with how long it was kept.
type Finish struct {
	Title string  `json:"title"`
	Days  float64 `json:"days"`
}

// Stats is the year-in-review summary.
type Stats struct {
	Year         int     `json:"year"`
	Years        []int   `json:"years"`
	Books        []Book  `json:"books"` // distinct titles, most-borrowed then earliest first
	DNF          []Book  `json:"dnf"`   // titles marked did-not-finish; excluded from every other field
	TotalBorrows int     `json:"totalBorrows"`
	Audiobooks   int     `json:"audiobooks"`
	Ebooks       int     `json:"ebooks"`
	Months       [12]int `json:"months"` // borrows per month, Jan..Dec
	TopMonth     string  `json:"topMonth"`
	TopAuthors   []Count `json:"topAuthors"`
	TopNarrators []Count `json:"topNarrators"`
	TopPublisher []Count `json:"topPublishers"`
	Libraries    []Count `json:"libraries"`
	Rereads      []Book  `json:"rereads"` // titles borrowed more than once this year

	// Loan lengths, from loans that ended with a "Returned" event.
	ReturnedLoans int     `json:"returnedLoans"`
	AvgDaysKept   float64 `json:"avgDaysKept"`
	Fastest       *Finish `json:"fastest,omitempty"`
	// Hold waits, from borrows that followed a hold on the same title.
	HeldLoans   int     `json:"heldLoans"`
	AvgWaitDays float64 `json:"avgWaitDays"`
	LongestWait *Finish `json:"longestWait,omitempty"` // Days is the wait
	// Lengths, counted once per distinct title. Known* say how many titles had
	// a length available.
	MinutesListened int  `json:"minutesListened"`
	PagesRead       int  `json:"pagesRead"`
	KnownMinutes    int  `json:"knownMinutes"`
	KnownPages      int  `json:"knownPages"`
	MetaReady       bool `json:"metaReady"` // SetMeta has been called
}

// ForYear computes stats for a single calendar year (local time), with loan
// end times measured as of now. Titles whose Book.Key is in dnf are listed in
// Stats.DNF and left out of everything else.
func (ex *Export) ForYear(year int, now time.Time, dnf map[string]bool) Stats {
	s := Stats{Year: year, Years: ex.Years(), MetaReady: ex.meta != nil}
	books := map[string]*Book{}
	dnfBooks := map[string]*Book{}
	authors := map[string]int{}
	narrators := map[string]int{}
	narratorMinutes := map[string]int{}
	publishers := map[string]int{}
	libraries := map[string]int{}
	var keptDays, waitDays float64

	for _, l := range ex.Loans(now) {
		e := l.event
		t := e.Time()
		if t.Year() != year {
			continue
		}
		key := e.Key()
		target := books
		if dnf[key] {
			target = dnfBooks
		}
		b, seen := target[key]
		if !seen {
			b = ex.newBook(key, e)
			target[key] = b
		}
		b.Borrows++
		b.Loans = append(b.Loans, l)
		b.First = min(b.First, e.Timestamp)
		b.Last = max(b.Last, l.Start)
		if l.Status == LoanReturned {
			b.Last = max(b.Last, l.End)
		}
		if dnf[key] {
			continue
		}

		s.TotalBorrows++
		s.Months[t.Month()-1]++
		if e.Library.Text != "" {
			libraries[e.Library.Text]++
		}
		if l.Status == LoanReturned {
			s.ReturnedLoans++
			keptDays += l.Days
			if s.Fastest == nil || l.Days < s.Fastest.Days {
				s.Fastest = &Finish{Title: e.Title.Text, Days: l.Days}
			}
		}
		if l.Held {
			s.HeldLoans++
			waitDays += l.WaitDays
			if s.LongestWait == nil || l.WaitDays > s.LongestWait.Days {
				s.LongestWait = &Finish{Title: e.Title.Text, Days: l.WaitDays}
			}
		}
		if seen {
			continue // per-title tallies below count each title once
		}
		switch b.Format {
		case "audiobook":
			s.Audiobooks++
			for _, n := range b.Narrators {
				narrators[n]++
				narratorMinutes[n] += b.Minutes // a co-narrated book counts fully for each
			}
			if b.Minutes > 0 {
				s.MinutesListened += b.Minutes
				s.KnownMinutes++
			}
		case "ebook":
			s.Ebooks++
			if b.Pages > 0 {
				s.PagesRead += b.Pages
				s.KnownPages++
			}
		}
		for _, a := range SplitAuthors(b.Author) {
			authors[a]++
		}
		if e.Publisher != "" {
			publishers[e.Publisher]++
		}
	}
	if s.ReturnedLoans > 0 {
		s.AvgDaysKept = round1(keptDays / float64(s.ReturnedLoans))
	}
	if s.HeldLoans > 0 {
		s.AvgWaitDays = round1(waitDays / float64(s.HeldLoans))
	}

	for _, b := range books {
		s.Books = append(s.Books, *b)
		if b.Borrows > 1 {
			s.Rereads = append(s.Rereads, *b)
		}
	}
	for _, b := range dnfBooks {
		s.DNF = append(s.DNF, *b)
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
	sort.Slice(s.DNF, func(i, j int) bool { return s.DNF[i].Last > s.DNF[j].Last })

	s.TopAuthors = top(authors, TopN)
	// Narrators rank by time listened (then books), since one long series
	// narrator can outweigh several short books.
	s.TopNarrators = top(narrators, 0)
	for i := range s.TopNarrators {
		s.TopNarrators[i].Minutes = narratorMinutes[s.TopNarrators[i].Name]
	}
	sort.SliceStable(s.TopNarrators, func(i, j int) bool { return s.TopNarrators[i].Minutes > s.TopNarrators[j].Minutes })
	if len(s.TopNarrators) > TopN {
		s.TopNarrators = s.TopNarrators[:TopN]
	}
	s.TopPublisher = top(publishers, TopN)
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

func (ex *Export) newBook(key string, e Event) *Book {
	meta := ex.meta[e.Title.TitleID]
	return &Book{
		Key:       key,
		TitleID:   e.Title.TitleID,
		ISBN:      e.ISBN,
		Title:     e.Title.Text,
		Author:    e.Author,
		Narrators: meta.Narrators,
		Minutes:   meta.Minutes,
		Pages:     meta.Pages,
		CoverURL:  e.Cover.URL,
		Color:     e.Cover.Color,
		Format:    e.Cover.Format,
		URL:       e.Title.URL,
		First:     e.Timestamp,
	}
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
// TopN is how many top authors, narrators and publishers Stats lists.
const TopN = 10

func top(m map[string]int, n int) []Count {
	out := make([]Count, 0, len(m))
	for k, v := range m {
		out = append(out, Count{Name: k, Count: v})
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

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }
