//go:build js && wasm

// Command wasm exposes the review package to JavaScript as the global `libby`.
//
//	libby.load(text)   -> {years:[...]} | {error}
//	libby.enrich()     -> Promise<void>     // looks up narrators, audiobook lengths, ebook pages
//	libby.stats(year, dnfKeys?) -> stats object | {error}
package main

import (
	"encoding/json"
	"fmt"
	"sync"
	"syscall/js"
	"time"

	"github.com/mvndaai/libby-year-in-review/review"
)

var current *review.Export

func main() {
	js.Global().Set("libby", js.ValueOf(map[string]any{
		"load":  js.FuncOf(load),
		"stats": js.FuncOf(stats),

		"enrich": js.FuncOf(enrich),
	}))
	js.Global().Call("dispatchEvent", js.Global().Get("Event").New("libby-ready"))
	select {}
}

// toJS converts a Go value to a plain JS object via JSON.
func toJS(v any) js.Value {
	b, err := json.Marshal(v)
	if err != nil {
		return errJS(err)
	}
	return js.Global().Get("JSON").Call("parse", string(b))
}

func errJS(err error) js.Value { return js.ValueOf(map[string]any{"error": err.Error()}) }

func load(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return errJS(fmt.Errorf("load(text) needs the export JSON"))
	}
	ex, err := review.Parse([]byte(args[0].String()))
	if err != nil {
		return errJS(err)
	}
	current = ex
	return toJS(map[string]any{"years": ex.Years()})
}

func stats(_ js.Value, args []js.Value) any {
	if current == nil {
		return errJS(fmt.Errorf("no export loaded"))
	}
	if len(args) < 1 {
		return errJS(fmt.Errorf("stats(year, dnfKeys) needs a year"))
	}
	dnf := map[string]bool{}
	if len(args) > 1 && args[1].Type() == js.TypeObject {
		for i := range args[1].Length() {
			dnf[args[1].Index(i).String()] = true
		}
	}
	return toJS(current.ForYear(args[0].Int(), time.Now(), dnf))
}

// promise runs fn in a goroutine and settles a JS Promise with its result.
func promise(fn func() (any, error)) js.Value {
	return js.Global().Get("Promise").New(js.FuncOf(func(_ js.Value, p []js.Value) any {
		resolve, reject := p[0], p[1]
		go func() {
			v, err := fn()
			if err != nil {
				reject.Invoke(js.Global().Get("Error").New(err.Error()))
				return
			}
			resolve.Invoke(v)
		}()
		return nil
	}))
}

// enrich looks up what the export lacks: narrators and running times from
// the OverDrive catalog, and ebook page counts from Open Library. A failed
// page lookup only leaves that book without a page count.
func enrich(js.Value, []js.Value) any {
	ex := current
	return promise(func() (any, error) {
		if ex == nil {
			return nil, fmt.Errorf("no export loaded")
		}
		meta := review.Meta{}
		var mu sync.Mutex
		var wg sync.WaitGroup

		urls := review.MetaURLs(ex.TitleIDs())
		errs := make([]error, len(urls))
		for i, u := range urls {
			wg.Go(func() {
				body, err := get(u)
				if err == nil {
					mu.Lock()
					err = review.ParseMeta([]byte(body), meta)
					mu.Unlock()
				}
				errs[i] = err
			})
		}

		sem := make(chan struct{}, 4) // be polite to Open Library
		for _, b := range ex.Ebooks() {
			wg.Go(func() {
				sem <- struct{}{}
				defer func() { <-sem }()
				for _, u := range review.PagesURLs(b) {
					body, err := get(u)
					if err != nil {
						continue
					}
					if n, _ := review.ParsePages([]byte(body)); n > 0 {
						mu.Lock()
						tm := meta[b.TitleID]
						tm.Pages = n
						meta[b.TitleID] = tm
						mu.Unlock()
						return
					}
				}
			})
		}
		wg.Wait()

		for _, err := range errs {
			if err != nil {
				return nil, fmt.Errorf("looking up narrators and lengths: %w", err)
			}
		}

		// Some titles have no formats in the general catalog; ask the library
		// they were borrowed from. A failure here only leaves those lengths unknown.
		for _, u := range ex.LibraryMetaURLs(meta) {
			wg.Go(func() {
				if body, err := get(u); err == nil {
					mu.Lock()
					_ = review.ParseMeta([]byte(body), meta)
					mu.Unlock()
				}
			})
		}
		wg.Wait()
		ex.SetMeta(meta)
		return nil, nil
	})
}

// get fetches u with the browser's fetch API. net/http would work too but
// roughly triples the size of the wasm binary.
func get(u string) (string, error) {
	resp, err := await(js.Global().Call("fetch", u))
	if err != nil {
		return "", err
	}
	if !resp.Get("ok").Bool() {
		return "", fmt.Errorf("HTTP %d", resp.Get("status").Int())
	}
	text, err := await(resp.Call("text"))
	if err != nil {
		return "", err
	}
	return text.String(), nil
}

// await blocks the calling goroutine until the JS promise settles.
func await(promise js.Value) (js.Value, error) {
	type result struct {
		v   js.Value
		err error
	}
	ch := make(chan result, 1)
	onOK := js.FuncOf(func(_ js.Value, a []js.Value) any { ch <- result{v: a[0]}; return nil })
	onErr := js.FuncOf(func(_ js.Value, a []js.Value) any {
		ch <- result{err: fmt.Errorf("%s", a[0].Call("toString").String())}
		return nil
	})
	defer onOK.Release()
	defer onErr.Release()
	promise.Call("then", onOK, onErr)
	r := <-ch
	return r.v, r.err
}
