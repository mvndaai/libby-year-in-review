//go:build js && wasm

// Command wasm exposes the review package to JavaScript as the global `libby`.
//
//	libby.fetch(link)  -> Promise<string>   // fetches export JSON text
//	libby.load(text)   -> {years:[...]} | {error}
//	libby.stats(year)  -> stats object | {error}
package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"syscall/js"

	"github.com/mvndaai/libby-year-in-review/review"
)

var current *review.Export

func main() {
	js.Global().Set("libby", js.ValueOf(map[string]any{
		"fetch": js.FuncOf(fetchLink),
		"load":  js.FuncOf(load),
		"stats": js.FuncOf(stats),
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
		return errJS(fmt.Errorf("stats(year) needs a year"))
	}
	return toJS(current.ForYear(args[0].Int()))
}

// fetchLink returns a Promise. It tries the Libby link directly first and,
// because Libby does not send CORS headers, falls back to the same-origin
// proxy served by cmd/server.
func fetchLink(_ js.Value, args []js.Value) any {
	link := ""
	if len(args) > 0 {
		link = args[0].String()
	}
	return js.Global().Get("Promise").New(js.FuncOf(func(_ js.Value, p []js.Value) any {
		resolve, reject := p[0], p[1]
		go func() {
			text, err := fetchText(link)
			if err != nil {
				reject.Invoke(js.Global().Get("Error").New(err.Error()))
				return
			}
			resolve.Invoke(text)
		}()
		return nil
	}))
}

func fetchText(link string) (string, error) {
	link, err := review.CheckLink(link)
	if err != nil {
		return "", err
	}
	if text, err := get(link); err == nil {
		return text, nil
	}
	text, err := get("api/fetch?url=" + url.QueryEscape(link))
	if err != nil {
		return "", fmt.Errorf("could not download the export (%v). Open the link, save the file, and upload or paste it instead", err)
	}
	return text, nil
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
