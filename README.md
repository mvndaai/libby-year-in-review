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
- **Books**: every book that year, to find and add to the image. Search by title, author or
  narrator, and sort by last borrowed or returned, title, or author. Sorting doesn't change
  the image order.
- **Did not finish**: mark a book DNF and it's left out of every total (book count, hours,
  pages, authors, narrators, months, fastest finish) and off the image. Undo puts it back.

Everything is saved in the browser's localStorage, including the pasted timeline and
the choices for each year, so a refresh keeps your work. "Clear saved data" resets it.

## How the numbers work
- **Loan length**: each borrow is paired with the next "Returned" event for the same title
  (matched by Libby `titleId`, which every entry has; some lack an ISBN). Borrows with no
  return are assumed to run the full lending period from the export ("21 days"), or until
  the next borrow of that title. Holds are ignored.
- **Narrators and audiobook hours** come from OverDrive's public catalog API
  (`thunder.api.overdrive.com/v2/media/bulk`), which Libby itself uses.
- **Ebook pages** come from Open Library (median page count across the work's editions),
  looked up by ISBN, then by title and author.
- Hours and pages count each distinct title once per year, and assume you finished it
  (mark it DNF if you didn't).

All of these APIs allow browser requests, so the app works on static hosting such as
GitHub Pages.

## Run locally
```sh
make serve   # builds web/main.wasm and serves web/ at http://localhost:8080
```
Any static file server pointed at `web/` works too, after `make build`.

## Layout
- `review/` – pure Go: parse the export, pair loans, compute per-year stats (`go test ./...`).
- `cmd/wasm/` – exposes `libby.load`, `libby.enrich`, `libby.stats` to JavaScript.
- `cmd/server/` – tiny static file server for local testing.
- `web/` – `index.html` + `app.js` (input, cover arranger, book list, DNF, canvas drawing).
