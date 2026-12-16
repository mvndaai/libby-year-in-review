# libby-year-in-review
Make a year in review similar to ones in other apps from libby.

A Go app compiled to WebAssembly. Paste your Libby timeline export and it draws a
shareable 1080×1920 image of what you borrowed that year: book count, hours listened,
pages read, a cover collage you choose, top authors, top narrators, busiest month,
borrows per month, and your fastest finish.

## Use it
1. In Libby: **Shelf → Timeline**, and **remove all filters** so it shows everything.
2. **Actions → Export Timeline → Data (JSON)**.
3. Open the link it gives you and copy all the text (or save the file).
4. Paste or upload it into the page.

Libby's link can't be fetched by the page itself: it sends no CORS headers, so browsers
block other sites from downloading it. That's why the JSON is pasted in.

The page has three parts next to the image preview:
- **On the image**: the covers on the image, in order. Drag to rearrange (mouse or touch),
  or focus a cover and use the arrow keys; × or Delete removes one. "Show" limits how many
  appear; covers past the limit stay in the list, faded.
  If a cover looks squished, its 1:1 button redraws it as square art: OverDrive serves
  every cover at 3:4, and some square audiobook art gets squeezed to fit.
- **Books**: every book that year, to find and add to the image. Search by title, author or
  narrator, and sort by last borrowed or returned, title, or author. Sorting doesn't change
  the image order.
- **Did not finish**: mark a book DNF and it's left out of every total (book count, hours,
  pages, authors, narrators, months, fastest finish) and off the image. Undo puts it back.

Everything is saved in the browser's localStorage, including the pasted timeline and
the choices for each year, so a refresh keeps your work. "Clear saved data" resets it.

The image layout follows what you borrowed that year: audiobooks only (hours and
narrators up front), ebooks only (pages, top publishers), or both. With at least two books
of known length it also shows the longest and shortest listen (or read).

**Image options** (saved for every year):
- **Tagline**: the line under the headline. Choose days of nonstop listening, the
  audiobook/ebook split, hours listened, number of authors, books a month, your own words,
  or none. "Automatic" picks one that fits the year.
- **Top lists**: top 3, 5 or 10 authors and narrators. Longer lists leave less room for
  covers.
- **Background**: a gradient from the cover colors, one cover blurred (pick which), or a
  gradient between two colors you choose.
- **Sections**: top authors, top narrators (top publishers in an ebook-only year),
  longest, shortest, busiest month, fastest finish, longest hold wait and retail value. Each can be turned off, and you can
  drag them (or focus one and use the arrow keys) to reorder. They fill the space under the
  covers two per row, in that order, and the cover grid grows into the room left by any
  you turn off.
- **Checkboxes**: book counts next to top authors and hours next to top narrators (both on
  by default), and total borrows and your library name in the footer (off by default,
  since a library name can hint at where you live).

Top narrators are ranked by hours listened, then by number of books.

## How the numbers work
- **Loan length**: each borrow is paired with the next "Returned" event for the same title
  (matched by Libby `titleId`, which every entry has; some lack an ISBN). Borrows with no
  return are assumed to run the full lending period from the export ("21 days"), or until
  the next borrow of that title.
- **Hold wait**: a borrow that follows a "Placed on hold" event for the same title (with no
  borrow in between) waited from the latest such hold to the borrow. It counts in the year
  of the borrow. Holds that never turned into a borrow are ignored.
- **Narrators and audiobook hours** come from OverDrive's public catalog API
  (`thunder.api.overdrive.com/v2/media/bulk`), which Libby itself uses. The general catalog
  lists no formats (so no running time) for some titles, often ones no longer sold. Those
  are looked up again at the library you borrowed them from
  (`/v2/libraries/<library>/media/bulk`).
- **Ebook pages** come from Open Library (median page count across the work's editions),
  looked up by ISBN, then by title and author.
- Hours and pages count each distinct title once per year, and assume you finished it
  (mark it DNF if you didn't).
- **Retail value** comes from Apple's iTunes Search API (US Apple Books store): ebooks by
  ISBN, then by title and author; audiobooks by title and author, accepting only a
  same-title match. The bar at the bottom of the page makes one test request on load (a
  fixed search, none of your books): green with a "Look up prices" button if the browser
  can reach Apple (with fetch, or JSONP if there are no CORS headers), red with the error
  if it can't. Your titles go to Apple only when you press the button. Apple allows about
  20 requests a minute, so lookups are spaced about 3 seconds apart and saved as they
  arrive. Every book in the Books list has a price box: type your own price to fill in a
  book Apple didn't have (shown in red) or to override Apple's; clear it to go back to
  Apple's price.

All of these APIs allow browser requests, so the app works on static hosting such as
GitHub Pages.

## Run locally
Needs [TinyGo](https://tinygo.org) (`brew install tinygo`).
```sh
make serve      # builds web/main.wasm with TinyGo and serves the repo root at http://localhost:8080
make serve-go   # same with the standard Go toolchain: readable panics for debugging
make test       # Go tests, the same tests under TinyGo, and wasm vet
```
Any static file server pointed at the repo root works too, after `make build`.

TinyGo makes the wasm about 1 MB (0.4 MB gzipped) instead of 5.3 MB (1.4 MB gzipped)
with the standard toolchain.

`wasm_exec.js`, the glue between the browser and the compiled wasm, must match the exact
compiler version, so it isn't committed. Each build runs `scripts/wasm-exec-src.sh`,
which writes `web/wasm_exec_src.js` with the jsDelivr URL for that version
(`tinygo-org/tinygo@v<version>/targets/wasm_exec.js`, or `golang/go@<version>/lib/wasm/`
for `build-go`) and an integrity hash of the compiler's own copy. The page loads the
script from that URL, and the browser refuses it if it doesn't match. Development
builds of a compiler have no release tag on the CDN, so the script stops with an error.

## GitHub Pages
`index.html` is at the repo root, and the built `web/main.wasm` and `web/wasm_exec_src.js`
are committed, so Pages can serve the repo as-is: **Settings → Pages → Deploy from a
branch → `main` / (root)**. `.nojekyll` turns off Jekyll processing. After changing Go
code or upgrading TinyGo, run `make build` and commit both files (not a `make build-go`
build).

## Layout
- `review/` – pure Go: parse the export, pair loans, compute per-year stats (`go test ./...`).
- `cmd/wasm/` – exposes `libby.load`, `libby.enrich`, `libby.stats` to JavaScript.
- `cmd/server/` – tiny static file server for local testing.
- `index.html` – the page.
- `web/` – `app.js` (input, cover arranger, book list, DNF, canvas drawing) and the built wasm.
