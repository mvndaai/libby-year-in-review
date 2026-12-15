package review

import (
	"regexp"
	"sort"
	"strconv"
	"time"
)

// Loan statuses.
const (
	LoanReturned = "returned" // a matching "Returned" event ended it
	LoanExpired  = "expired"  // no return; assumed to run the full lending period
	LoanActive   = "active"   // no return and the lending period hasn't ended yet
)

// DefaultLoanDays is assumed when the export never says how long loans are.
const DefaultLoanDays = 21

// Loan is one borrow of a title and how long it was kept.
type Loan struct {
	Start  int64   `json:"start"` // unix millis
	End    int64   `json:"end"`   // unix millis; return time, expiry, or now
	Days   float64 `json:"days"`
	Status string  `json:"status"`

	event Event
}

var daysRe = regexp.MustCompile(`(\d+)\s*days?`)

// LoanPeriod returns the lending period in days stated in a "Borrowed" event's
// details (e.g. " 21 days "), or 0.
func LoanPeriod(e Event) int {
	if e.Activity != Borrowed {
		return 0
	}
	m := daysRe.FindStringSubmatch(e.Details)
	if m == nil {
		return 0
	}
	n, _ := strconv.Atoi(m[1])
	return n
}

// typicalLoanDays is the most common lending period stated in the export.
func (ex *Export) typicalLoanDays() int {
	counts := map[int]int{}
	best := 0
	for _, e := range ex.Timeline {
		if n := LoanPeriod(e); n > 0 {
			counts[n]++
			if counts[n] > counts[best] || (counts[n] == counts[best] && n > best) {
				best = n
			}
		}
	}
	if best == 0 {
		return DefaultLoanDays
	}
	return best
}

// Loans pairs every "Borrowed" event with the first "Returned" event for the
// same title that follows it, before any later borrow of that title. Borrows
// with no return are assumed to run the full lending period (from the borrow's
// details, else the export's typical period) or until the next borrow, and are
// "active" if that period hasn't ended by now. Loans are sorted by start time.
func (ex *Export) Loans(now time.Time) []Loan {
	byTitle := map[string][]Event{}
	for _, e := range ex.Timeline {
		if e.Activity == Borrowed || e.Activity == Returned {
			byTitle[e.Key()] = append(byTitle[e.Key()], e)
		}
	}
	typical := ex.typicalLoanDays()
	nowMs := now.UnixMilli()

	var loans []Loan
	for _, events := range byTitle {
		sort.SliceStable(events, func(i, j int) bool { return events[i].Timestamp < events[j].Timestamp })
		for i, e := range events {
			if e.Activity != Borrowed {
				continue
			}
			l := Loan{Start: e.Timestamp, event: e}
			period := LoanPeriod(e)
			if period == 0 {
				period = typical
			}
			l.End = e.Timestamp + int64(period)*24*int64(time.Hour/time.Millisecond)
			l.Status = LoanExpired
			if i+1 < len(events) {
				next := events[i+1]
				switch {
				case next.Activity == Returned:
					l.End, l.Status = next.Timestamp, LoanReturned
				case next.Timestamp < l.End: // borrowed again before it would have expired
					l.End = next.Timestamp
				}
			}
			if l.Status == LoanExpired && l.End > nowMs {
				l.End, l.Status = nowMs, LoanActive
			}
			l.Days = round1(float64(l.End-l.Start) / float64(24*time.Hour/time.Millisecond))
			loans = append(loans, l)
		}
	}
	sort.Slice(loans, func(i, j int) bool { return loans[i].Start < loans[j].Start })
	return loans
}
