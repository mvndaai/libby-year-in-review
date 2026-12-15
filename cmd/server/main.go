// Command server serves the web app and a small proxy for Libby share links,
// which the browser cannot fetch directly because Libby sends no CORS headers.
package main

import (
	"flag"
	"io"
	"log"
	"net/http"
	"time"

	"github.com/mvndaai/libby-year-in-review/review"
)

func main() {
	addr := flag.String("addr", "localhost:8080", "listen address")
	dir := flag.String("dir", "web", "directory with index.html and main.wasm")
	flag.Parse()

	client := &http.Client{Timeout: 20 * time.Second}
	mux := http.NewServeMux()
	mux.Handle("/", http.FileServer(http.Dir(*dir)))
	mux.HandleFunc("GET /api/fetch", func(w http.ResponseWriter, r *http.Request) {
		link, err := review.CheckLink(r.URL.Query().Get("url"))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		resp, err := client.Get(link)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			http.Error(w, "libby returned "+resp.Status, http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.Copy(w, io.LimitReader(resp.Body, 20<<20))
	})

	log.Printf("serving %s on http://%s", *dir, *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
