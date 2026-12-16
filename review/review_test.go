package review

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func ms(y int, m time.Month, d int) int64 {
	return time.Date(y, m, d, 12, 0, 0, 0, time.Local).UnixMilli()
}

var now = time.Date(2026, 12, 15, 12, 0, 0, 0, time.Local)

func ev(id, title, author, format, activity, details string, ts int64) string {
	return fmt.Sprintf(`{"cover":{"format":%q},"title":{"text":%q,"titleId":%q},"author":%q,"publisher":"P","timestamp":%d,"activity":%q,"details":%q,"library":{"text":"L"}}`,
		format, title, id, author, ts, activity, details)
}

func export(t *testing.T, events ...string) *Export {
	t.Helper()
	ex, err := Parse([]byte(`{"version":1,"timeline":[` + strings.Join(events, ",") + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	return ex
}

func TestForYear(t *testing.T) {
	ex := export(t,
		ev("1", "A", "X, Y", "audiobook", "Borrowed", "", ms(2025, 3, 1)),
		ev("1", "A", "X, Y", "audiobook", "Borrowed", "", ms(2025, 3, 20)),
		ev("2", "B", "X", "ebook", "Borrowed", "", ms(2025, 7, 4)),
		ev("2", "B", "X", "ebook", "Returned", " 18 days  early", ms(2025, 7, 7)),
		ev("3", "C", "Z", "ebook", "Placed on hold", "", ms(2025, 8, 1)),
		ev("4", "D", "Z", "ebook", "Borrowed", "", ms(2024, 1, 1)),
	)
	if got := ex.Years(); len(got) != 2 || got[0] != 2025 || got[1] != 2024 {
		t.Fatalf("years = %v (holds-only years must not appear)", got)
	}
	s := ex.ForYear(2025, now, nil)
	if len(s.Books) != 2 || s.TotalBorrows != 3 {
		t.Fatalf("books=%d borrows=%d", len(s.Books), s.TotalBorrows)
	}
	if s.Books[0].Title != "A" || s.Books[0].Borrows != 2 || len(s.Books[0].Loans) != 2 {
		t.Fatalf("top book = %+v", s.Books[0])
	}
	if s.Audiobooks != 1 || s.Ebooks != 1 {
		t.Fatalf("formats = %d/%d", s.Audiobooks, s.Ebooks)
	}
	if s.TopAuthors[0] != (Count{Name: "X", Count: 2}) {
		t.Fatalf("top author = %+v", s.TopAuthors)
	}
	if s.TopMonth != "March" || s.Months[2] != 2 {
		t.Fatalf("top month = %s %v", s.TopMonth, s.Months)
	}
	if s.ReturnedLoans != 1 || s.AvgDaysKept != 3 || s.Fastest == nil || s.Fastest.Title != "B" {
		t.Fatalf("returns = %d avg=%v fastest=%+v", s.ReturnedLoans, s.AvgDaysKept, s.Fastest)
	}
	if s.MetaReady || len(s.TopNarrators) != 0 {
		t.Fatalf("narrators before SetMeta: %v", s.TopNarrators)
	}
}

func TestLoans(t *testing.T) {
	ex := export(t,
		// Borrowed and returned after 4 days.
		ev("1", "A", "X", "audiobook", "Borrowed", " 21 days ", ms(2026, 11, 1)),
		ev("1", "A", "X", "audiobook", "Returned", " 17 days  early", ms(2026, 11, 5)),
		// No return: runs the stated 14-day period.
		ev("2", "B", "X", "audiobook", "Borrowed", " 14 days ", ms(2026, 1, 1)),
		// No return, no period: typical period (21 days, most common here), cut short by a re-borrow.
		ev("3", "C", "X", "audiobook", "Borrowed", "", ms(2026, 2, 1)),
		ev("3", "C", "X", "audiobook", "Borrowed", " 21 days ", ms(2026, 2, 11)),
		ev("4", "D", "X", "audiobook", "Borrowed", " 21 days ", ms(2025, 2, 11)),
		// Still on loan.
		ev("5", "E", "X", "audiobook", "Borrowed", " 21 days ", ms(2026, 12, 10)),
	)
	want := map[string][]string{
		"A": {"returned 4"},
		"B": {"expired 14"},
		"C": {"expired 10", "expired 21"},
		"D": {"expired 21"},
		"E": {"active 5"},
	}
	got := map[string][]string{}
	for _, l := range ex.Loans(now) {
		got[l.event.Title.Text] = append(got[l.event.Title.Text], fmt.Sprintf("%s %v", l.Status, l.Days))
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("loans\n got %v\nwant %v", got, want)
	}
}

func TestHoldWaits(t *testing.T) {
	ex := export(t,
		// Hold placed in 2025, borrowed 40 days later in 2026: counts in 2026.
		ev("1", "A", "X", "audiobook", "Placed on hold", "", ms(2025, 12, 1)),
		ev("1", "A", "X", "audiobook", "Borrowed", "", ms(2026, 1, 10)),
		// Re-placed hold: the wait is from the latest one.
		ev("2", "B", "X", "audiobook", "Placed on hold", "", ms(2026, 2, 1)),
		ev("2", "B", "X", "audiobook", "Placed on hold", "", ms(2026, 3, 1)),
		ev("2", "B", "X", "audiobook", "Borrowed", "", ms(2026, 3, 11)),
		// The second borrow had no hold after the first borrow.
		ev("2", "B", "X", "audiobook", "Borrowed", "", ms(2026, 6, 1)),
		// Borrowed straight off the shelf.
		ev("3", "C", "X", "audiobook", "Borrowed", "", ms(2026, 4, 1)),
		// Hold still waiting: no borrow to pair with.
		ev("4", "D", "X", "audiobook", "Placed on hold", "", ms(2026, 5, 1)),
	)
	s := ex.ForYear(2026, now, nil)
	if s.HeldLoans != 2 || s.AvgWaitDays != 25 || s.LongestWait == nil || *s.LongestWait != (Finish{Title: "A", Days: 40}) {
		t.Fatalf("held=%d avg=%v longest=%+v", s.HeldLoans, s.AvgWaitDays, s.LongestWait)
	}
	if got := ex.ForYear(2026, now, map[string]bool{"1": true}); got.LongestWait.Title != "B" || got.HeldLoans != 1 {
		t.Fatalf("with A DNF: %+v", got.LongestWait)
	}
}

func TestLoanPeriod(t *testing.T) {
	for details, want := range map[string]int{" 21 days ": 21, " 7 day": 7, "": 0, "soon": 0} {
		if got := LoanPeriod(Event{Activity: Borrowed, Details: details}); got != want {
			t.Errorf("LoanPeriod(%q) = %d, want %d", details, got, want)
		}
	}
}

func TestNarrators(t *testing.T) {
	ex := export(t,
		ev("1", "A", "X", "audiobook", "Borrowed", "", ms(2026, 3, 1)),
		ev("2", "B", "Y", "audiobook", "Borrowed", "", ms(2026, 4, 1)),
		ev("3", "C", "Y", "ebook", "Borrowed", "", ms(2026, 5, 1)),
	)
	if got := ex.TitleIDs(); fmt.Sprint(got) != "[1 2 3]" {
		t.Fatalf("ids = %v", got)
	}
	m := Meta{"3": {Pages: 300}}
	err := ParseMeta([]byte(`[
		{"id":"1","creators":[{"name":"X","role":"Author"},{"name":"N1","role":"Narrator"},{"name":"N2","role":"Narrator"}],
		 "formats":[{"id":"audiobook-overdrive","duration":"14:14:56"},{"id":"audiobook-mp3","duration":"14:18:50"}]},
		{"id":"2","creators":[{"name":"N1","role":"Narrator"}],"formats":[{"id":"audiobook-mp3","duration":"01:00:00"}]}
	]`), m)
	if err != nil {
		t.Fatal(err)
	}
	ex.SetMeta(m)
	s := ex.ForYear(2026, now, nil)
	if !s.MetaReady || fmt.Sprint(s.TopNarrators) != "[{N1 2 919} {N2 1 859}]" {
		t.Fatalf("narrators = %v", s.TopNarrators)
	}
	if s.MinutesListened != 919 || s.KnownMinutes != 2 || s.PagesRead != 300 || s.KnownPages != 1 {
		t.Fatalf("lengths = %d min (%d), %d pages (%d)", s.MinutesListened, s.KnownMinutes, s.PagesRead, s.KnownPages)
	}
}

func TestNarratorOrderAndLibraryFallback(t *testing.T) {
	withLib := func(e string) string { return strings.Replace(e, `"text":"L"}`, `"text":"L","key":"lib"}`, 1) }
	ex := export(t,
		withLib(ev("1", "A", "X", "audiobook", "Borrowed", "", ms(2026, 3, 1))),
		withLib(ev("2", "B", "X", "audiobook", "Borrowed", "", ms(2026, 4, 1))),
		withLib(ev("3", "C", "Y", "audiobook", "Borrowed", "", ms(2026, 5, 1))),
	)
	m := Meta{}
	// The general catalog has no formats for title 2.
	if err := ParseMeta([]byte(`[
		{"id":"1","creators":[{"name":"Short","role":"Narrator"}],"formats":[{"id":"audiobook-mp3","duration":"02:00:00"}]},
		{"id":"2","creators":[{"name":"Short","role":"Narrator"}],"formats":[]},
		{"id":"3","creators":[{"name":"Long","role":"Narrator"}],"formats":[{"id":"audiobook-mp3","duration":"20:00:00"}]}
	]`), m); err != nil {
		t.Fatal(err)
	}
	urls := ex.LibraryMetaURLs(m)
	if fmt.Sprint(urls) != "[https://thunder.api.overdrive.com/v2/libraries/lib/media/bulk?titleIds=2]" {
		t.Fatalf("library urls = %v", urls)
	}
	// The library's copy has the duration but no creators; narrators stay.
	if err := ParseMeta([]byte(`[{"id":"2","formats":[{"id":"audiobook-overdrive","duration":"03:00:00"}]}]`), m); err != nil {
		t.Fatal(err)
	}
	ex.SetMeta(m)
	s := ex.ForYear(2026, now, nil)
	if fmt.Sprint(s.TopNarrators) != "[{Long 1 1200} {Short 2 300}]" {
		t.Fatalf("narrators = %v", s.TopNarrators)
	}
	if len(ex.LibraryMetaURLs(m)) != 0 {
		t.Fatal("no more lookups needed")
	}
}

func TestMetaURLs(t *testing.T) {
	ids := make([]string, MetaBatchSize+1)
	for i := range ids {
		ids[i] = fmt.Sprint(i)
	}
	urls := MetaURLs(ids)
	if len(urls) != 2 || !strings.HasSuffix(urls[1], "titleIds="+fmt.Sprint(MetaBatchSize)) {
		t.Fatalf("urls = %v", urls)
	}
}

func TestParseErrors(t *testing.T) {
	for _, in := range []string{"", "nope", `{"timeline":[]}`} {
		if _, err := Parse([]byte(in)); err == nil {
			t.Errorf("Parse(%q) expected error", in)
		}
	}
}

func TestParseDuration(t *testing.T) {
	for in, want := range map[string]int{"14:18:50": 859, "01:00": 60, "00:00:29": 0, "": 0, "x:10": 0, "1": 0} {
		if got := ParseDuration(in); got != want {
			t.Errorf("ParseDuration(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestPages(t *testing.T) {
	urls := PagesURLs(EbookRef{ISBN: "978", Title: "The Captain", Author: "A B, C D"})
	if len(urls) != 2 || !strings.Contains(urls[0], "isbn=978") || !strings.Contains(urls[1], "author=A+B&title=The+Captain") {
		t.Fatalf("urls = %v", urls)
	}
	if n, err := ParsePages([]byte(`{"docs":[{"number_of_pages_median":227}]}`)); n != 227 || err != nil {
		t.Fatalf("pages = %d, %v", n, err)
	}
	if n, err := ParsePages([]byte(`{"docs":[]}`)); n != 0 || err != nil {
		t.Fatalf("pages = %d, %v", n, err)
	}
}

func TestDNF(t *testing.T) {
	ex := export(t,
		ev("1", "A", "X", "audiobook", "Borrowed", "", ms(2026, 3, 1)),
		ev("1", "A", "X", "audiobook", "Returned", "", ms(2026, 3, 2)),
		ev("2", "B", "Y", "ebook", "Borrowed", "", ms(2026, 4, 1)),
		ev("2", "B", "Y", "ebook", "Borrowed", "", ms(2026, 5, 1)),
	)
	ex.SetMeta(Meta{"1": {Minutes: 600, Narrators: []string{"N"}}})
	s := ex.ForYear(2026, now, map[string]bool{"1": true})
	if len(s.Books) != 1 || s.Books[0].Title != "B" || s.Books[0].Borrows != 2 {
		t.Fatalf("books = %+v", s.Books)
	}
	if len(s.DNF) != 1 || s.DNF[0].Title != "A" || len(s.DNF[0].Loans) != 1 {
		t.Fatalf("dnf = %+v", s.DNF)
	}
	if s.TotalBorrows != 2 || s.Audiobooks != 0 || s.MinutesListened != 0 || len(s.TopNarrators) != 0 ||
		s.Fastest != nil || s.ReturnedLoans != 0 || s.Months[2] != 0 || s.TopAuthors[0].Name != "Y" {
		t.Fatalf("DNF title leaked into stats: %+v", s)
	}
}
