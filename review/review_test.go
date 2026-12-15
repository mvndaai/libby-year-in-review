package review

import (
	"fmt"
	"testing"
	"time"
)

func ms(y int, m time.Month, d int) int64 {
	return time.Date(y, m, d, 12, 0, 0, 0, time.Local).UnixMilli()
}

const sample = `{"version":1,"timeline":[
 {"cover":{"format":"audiobook"},"title":{"text":"A","titleId":"1"},"author":"X, Y","publisher":"P","timestamp":%d,"activity":"Borrowed","library":{"text":"L"}},
 {"cover":{"format":"audiobook"},"title":{"text":"A","titleId":"1"},"author":"X, Y","publisher":"P","timestamp":%d,"activity":"Borrowed","library":{"text":"L"}},
 {"cover":{"format":"ebook"},"title":{"text":"B","titleId":"2"},"author":"X","publisher":"Q","timestamp":%d,"activity":"Borrowed","library":{"text":"L"}},
 {"cover":{"format":"ebook"},"title":{"text":"C","titleId":"3"},"author":"Z","timestamp":%d,"activity":"Placed on hold"},
 {"cover":{"format":"ebook"},"title":{"text":"D","titleId":"4"},"author":"Z","timestamp":%d,"activity":"Borrowed"}
]}`

func TestForYear(t *testing.T) {
	data := []byte(fmt.Sprintf(sample, ms(2025, 3, 1), ms(2025, 3, 20), ms(2025, 7, 4), ms(2025, 8, 1), ms(2024, 1, 1)))
	ex, err := Parse(data)
	if err != nil {
		t.Fatal(err)
	}
	if got := ex.Years(); len(got) != 2 || got[0] != 2025 || got[1] != 2024 {
		t.Fatalf("years = %v", got)
	}
	s := ex.ForYear(2025)
	if len(s.Books) != 2 || s.TotalBorrows != 3 || s.Holds != 1 {
		t.Fatalf("books=%d borrows=%d holds=%d", len(s.Books), s.TotalBorrows, s.Holds)
	}
	if s.Books[0].Title != "A" || s.Books[0].Borrows != 2 {
		t.Fatalf("top book = %+v", s.Books[0])
	}
	if s.Audiobooks != 1 || s.Ebooks != 1 {
		t.Fatalf("formats = %d/%d", s.Audiobooks, s.Ebooks)
	}
	if s.TopAuthors[0] != (Count{"X", 2}) {
		t.Fatalf("top author = %+v", s.TopAuthors)
	}
	if s.TopMonth != "March" || s.Months[2] != 2 {
		t.Fatalf("top month = %s %v", s.TopMonth, s.Months)
	}
	if len(s.Rereads) != 1 {
		t.Fatalf("rereads = %v", s.Rereads)
	}
}

func TestParseErrors(t *testing.T) {
	for _, in := range []string{"", "nope", `{"timeline":[]}`} {
		if _, err := Parse([]byte(in)); err == nil {
			t.Errorf("Parse(%q) expected error", in)
		}
	}
}

func TestCheckLink(t *testing.T) {
	good := "https://share.libbyapp.com/data/29c178ae-b2ea-4e66-9155-363c2d3a5833/libbytimeline-all-all.json"
	if _, err := CheckLink(" " + good + " "); err != nil {
		t.Errorf("good link rejected: %v", err)
	}
	for _, bad := range []string{"", "http://share.libbyapp.com/data/x.json", "https://evil.com/data/x.json", "https://share.libbyapp.com.evil.com/data/x.json", "https://share.libbyapp.com/title/123"} {
		if _, err := CheckLink(bad); err == nil {
			t.Errorf("CheckLink(%q) expected error", bad)
		}
	}
}
