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
	// WaitDays is the time from placing the hold to borrowing; 0 with no hold.
	WaitDays float64 `json:"waitDays,omitempty"`
	Held     bool    `json:"held,omitempty"` // the borrow followed a hold

	event Event
}

const dayMs = float64(24 * time.Hour / time.Millisecond)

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
// "active" if that period hasn't ended by now. A borrow that follows a hold
// on the title (placed after any earlier borrow) gets the wait since the
// latest such hold. Loans are sorted by start time.
func (ex *Export) Loans(now time.Time) []Loan {
	byTitle := map[string][]Event{}
	holds := map[string][]int64{}
	for _, e := range ex.Timeline {
		switch e.Activity {
		case Borrowed, Returned:
			byTitle[e.Key()] = append(byTitle[e.Key()], e)
		case PlacedHold:
			holds[e.Key()] = append(holds[e.Key()], e.Timestamp)
		}
	}
	typical := ex.typicalLoanDays()
	nowMs := now.UnixMilli()

	var loans []Loan
	for key, events := range byTitle {
		sort.SliceStable(events, func(i, j int) bool { return events[i].Timestamp < events[j].Timestamp })
		var prevBorrow int64 = -1 << 62
		for i, e := range events {
			if e.Activity != Borrowed {
				continue
			}
			l := Loan{Start: e.Timestamp, event: e}
			var hold int64
			for _, h := range holds[key] {
				if h > prevBorrow && h <= e.Timestamp && (!l.Held || h > hold) {
					hold, l.Held = h, true
				}
			}
			if l.Held {
				l.WaitDays = round1(float64(e.Timestamp-hold) / dayMs)
			}
			prevBorrow = e.Timestamp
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
