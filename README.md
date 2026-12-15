# libby-year-in-review
Make a year in review similar to ones in other apps from libby.

A Go app compiled to WebAssembly. Paste the link to your Libby timeline export and it
draws a shareable 1080×1920 image of what you borrowed that year: book count, cover
collage, top authors, busiest month, and borrows per month.

## Get your export link
In Libby: **Shelf → Timeline → Actions → Export Timeline → Data (JSON)**, then copy the link
(`https://share.libbyapp.com/data/<id>/libbytimeline-all-all.json`).

## Run
```sh
make serve   # builds web/main.wasm and serves http://localhost:8080
```
Open `http://localhost:8080/?url=<your link>` to load it directly.

## Layout
- `review/` – pure Go: parse the export and compute per-year stats (tested with `go test`).
- `cmd/wasm/` – exposes `libby.fetch`, `libby.load`, `libby.stats` to JavaScript.
- `cmd/server/` – static file server plus `/api/fetch`, a proxy that only fetches
  `https://share.libbyapp.com/data/…` links. Libby sends no CORS headers, so a browser can't
  download the link directly.
- `web/` – `index.html` + `app.js` (form, book list, canvas drawing).

`web/` also works on static hosting such as GitHub Pages. Without the proxy, link loading
fails, so use the upload or paste option there.
