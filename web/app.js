// UI glue: the Go wasm module (window.libby) parses the export and computes
// stats; this file handles the input, the cover arranger, the book list, and
// drawing the image. Everything the user does is saved in localStorage so a
// refresh picks up where they left off.
"use strict";

const $ = (id) => document.getElementById(id);
const W = 1080, H = 1920;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MAX_COVERS = 40;
const DEFAULT_COVERS = 20;

let stats = null;
// Image options, shared by every year. Borrows and library are off by default:
// a library name can give away where someone lives.
const OPTION_DEFAULTS = {
  tagline: "auto", taglineText: "", topN: "3",
  bg: "auto", bg1: "#6b2d5c", bg2: "#0d0b10",
  authorCounts: true, narratorHours: true,
  borrows: false, library: false,
};
// SECTIONS are the stat blocks under the covers, in their default order.
const SECTIONS = [
  ["authors", "Top authors"],
  ["narrators", "Top narrators (publishers for ebooks)"],
  ["longest", "Longest"],
  ["shortest", "Shortest"],
  ["month", "Busiest month"],
  ["fastest", "Fastest finish"],
  ["wait", "Longest hold wait"],
  ["value", "Retail value (Apple prices)"],
];
const SECTION_LABELS = Object.fromEntries(SECTIONS);
let options = { ...OPTION_DEFAULTS };
// pick is the per-year state:
// { year, sort: "recent"|"title"|"author", covers: [key] (image order), count: "all"|number,
//   dnf: [key], square: [key] (covers whose square art was squeezed to 3:4 and should be un-squished),
//   bgCover: key ("" = first cover on the image) }
let pick = null;

// ---- storage ---------------------------------------------------------------

const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
  clearAll() {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith("libby-")) localStorage.removeItem(k);
    } catch { /* ignore */ }
  },
};

options = { ...OPTION_DEFAULTS, ...(store.get("libby-options") || {}) };
options.sections = normalizeSections(options);
for (const old of ["longestShortest", "longest", "shortest", "busiestMonth", "fastestFinish"]) delete options[old];

// normalizeSections returns [{id, on}] for every section: the saved order,
// then any missing ones. Older saves had one checkbox per section instead.
function normalizeSections(saved) {
  const off = new Set();
  if (saved.longestShortest === false) off.add("longest").add("shortest");
  if (saved.longest === false) off.add("longest");
  if (saved.shortest === false) off.add("shortest");
  if (saved.busiestMonth === false) off.add("month");
  if (saved.fastestFinish === false) off.add("fastest");
  const list = (Array.isArray(saved.sections) ? saved.sections : [])
    .filter((x) => x && x.id in SECTION_LABELS)
    .map((x) => ({ id: x.id, on: x.on !== false }));
  for (const [id] of SECTIONS) if (!list.some((x) => x.id === id)) list.push({ id, on: !off.has(id) });
  return list;
}

function saveOptions() {
  store.set("libby-options", options);
  if (stats) scheduleDraw();
}

// renderSections draws the reorderable list of image sections.
function renderSections() {
  $("sections").replaceChildren(...options.sections.map((sec, i) => {
    const box = el("input", { type: "checkbox", checked: sec.on });
    box.addEventListener("change", () => { sec.on = box.checked; saveOptions(); });
    const li = el("li", { tabIndex: 0, title: "Drag, or focus and use the arrow keys, to move." },
      el("span", { className: "handle", textContent: "⠿", ariaHidden: "true" }),
      el("label", {}, box, ` ${SECTION_LABELS[sec.id]}`),
      el("span", { className: "pos", textContent: i + 1 }));
    li.dataset.id = sec.id;
    return li;
  }));
}

function setSectionOrder(ids) {
  const byId = new Map(options.sections.map((x) => [x.id, x]));
  options.sections = ids.map((id) => byId.get(id)).filter(Boolean);
  renderSections();
  saveOptions();
}

// Same pointer drag as the cover arranger, but vertical.
let secDrag = null;
$("sections").addEventListener("pointerdown", (e) => {
  const li = e.target.closest("li");
  if (!li || e.target.closest("input, label") || e.button !== 0) return;
  secDrag = { li, x: e.clientX, y: e.clientY, active: false };
  li.setPointerCapture(e.pointerId);
});
$("sections").addEventListener("pointermove", (e) => {
  if (!secDrag) return;
  if (!secDrag.active) {
    if (Math.hypot(e.clientX - secDrag.x, e.clientY - secDrag.y) < 6) return;
    secDrag.active = true;
    secDrag.li.classList.add("dragging");
  }
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest("#sections li");
  if (!over || over === secDrag.li) return;
  const items = [...$("sections").children];
  if (items.indexOf(over) > items.indexOf(secDrag.li)) over.after(secDrag.li); else over.before(secDrag.li);
});
function endSectionDrag() {
  if (!secDrag) return;
  const { li, active } = secDrag;
  secDrag = null;
  li.classList.remove("dragging");
  if (active) setSectionOrder([...$("sections").children].map((x) => x.dataset.id));
}
$("sections").addEventListener("pointerup", endSectionDrag);
$("sections").addEventListener("pointercancel", endSectionDrag);
$("sections").addEventListener("keydown", (e) => {
  const li = e.target.closest("li");
  if (!li || e.target !== li) return;
  const delta = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
  if (!delta) return;
  e.preventDefault();
  const ids = options.sections.map((x) => x.id);
  const i = ids.indexOf(li.dataset.id), j = i + delta;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  setSectionOrder(ids);
  $("sections").querySelector(`[data-id="${ids[j]}"]`)?.focus();
});
renderSections();
for (const name of Object.keys(OPTION_DEFAULTS)) {
  const input = document.querySelector(`#options [name="${name}"]`);
  if (!input) continue;
  const isBox = input.type === "checkbox";
  if (isBox) input.checked = !!options[name];
  else {
    input.value = String(options[name]);
    if (input.tagName === "SELECT" && input.selectedIndex < 0) input.value = String(OPTION_DEFAULTS[name]);
    options[name] = input.value;
  }
  input.addEventListener(isBox || input.tagName === "SELECT" ? "change" : "input", () => {
    options[name] = isBox ? input.checked : input.value;
    store.set("libby-options", options);
    syncOptionInputs();
    if (stats) scheduleDraw();
  });
}

// syncOptionInputs shows only the inputs the chosen tagline and background need.
function syncOptionInputs() {
  const custom = document.querySelector('#options [name="taglineText"]');
  custom.hidden = options.tagline !== "custom";
  $("bgCover").hidden = options.bg !== "cover";
  document.querySelector("#options .colors").hidden = options.bg !== "custom";
}
syncOptionInputs();

$("bgCover").addEventListener("change", () => {
  pick.bgCover = $("bgCover").value;
  savePick();
  scheduleDraw();
});

// ---- boot wasm -------------------------------------------------------------

// The page scrolls itself to the results once the timeline loads, so the
// browser's own scroll restore on refresh would only fight it.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
window.addEventListener("libby-ready", () => {
  $("usePaste").disabled = false;
  $("usePaste").textContent = "Make my review";
  $("file").disabled = false;
  const saved = store.get("libby-export");
  if (typeof saved === "string" && saved) loadText(saved, true);
});

// loadWasmExec loads the Go/TinyGo glue script from the CDN. web/wasm_exec_src.js
// (written by `make build`) names the copy that matches the compiler that built
// main.wasm, with an integrity hash, so a mismatched file is refused.
function loadWasmExec() {
  return new Promise((resolve, reject) => {
    const { url, integrity } = window.wasmExec || {};
    if (!url) return reject(new Error("web/wasm_exec_src.js is missing. Run make build."));
    const s = document.createElement("script");
    s.src = url;
    if (integrity) s.integrity = integrity;
    s.crossOrigin = "anonymous";
    s.onload = resolve;
    s.onerror = () => reject(new Error(`couldn't load ${url} (offline, or it doesn't match this build)`));
    document.head.append(s);
  });
}

loadWasmExec()
  .then(() => {
    const go = new Go();
    return WebAssembly.instantiateStreaming(fetch("web/main.wasm"), go.importObject).then((r) => go.run(r.instance));
  })
  .catch((e) => setStatus("Could not start the app: " + e.message, true));

function setStatus(msg, isErr = false) {
  $("status").textContent = msg;
  $("status").classList.toggle("err", isErr);
}

// ---- inputs ----------------------------------------------------------------

$("file").addEventListener("change", async () => {
  const f = $("file").files[0];
  if (f) loadText(await f.text());
});

$("usePaste").addEventListener("click", () => {
  const text = $("paste").value.trim();
  if (!text) return setStatus("Paste the JSON from your Libby export link first.", true);
  loadText(text);
});

$("forget").addEventListener("click", () => {
  store.clearAll();
  location.reload();
});

function loadText(text, restored = false) {
  const res = libby.load(text);
  if (res.error) return setStatus(res.error, true);
  if (!restored) $("paste").value = "";
  const savedOK = store.set("libby-export", text);
  $("savedNote").hidden = false;
  $("savedNote").firstChild.textContent = restored
    ? "Using the timeline you loaded before. "
    : savedOK ? "Saved in this browser, so a refresh keeps your work. " : "Couldn't save in this browser, so a refresh will start over. ";

  const sel = $("year");
  sel.innerHTML = "";
  for (const y of res.years) sel.add(new Option(y, y));
  const lastYear = store.get("libby-year");
  sel.value = res.years.includes(lastYear) ? lastYear : res.years[0];

  setStatus("Looking up narrators, audiobook lengths and page counts…");
  $("result").hidden = false;
  showYear(Number(sel.value));
  // Jump past the import box to the image, on a fresh load and on a refresh.
  requestAnimationFrame(() => $("result").scrollIntoView({ behavior: restored ? "auto" : "smooth", block: "start" }));
  libby.enrich()
    .then(() => { setStatus(""); refresh(); })
    .catch((e) => setStatus(`Couldn't look up book details: ${e.message}`, true));
}

$("year").addEventListener("change", () => {
  store.set("libby-year", Number($("year").value));
  showYear(Number($("year").value));
});

// ---- formatting ------------------------------------------------------------

const nf = new Intl.NumberFormat();

function fmtDays(d) {
  if (d < 1) return "under a day";
  const n = Math.round(d);
  return `${n} day${n === 1 ? "" : "s"}`;
}

function fmtLength(b) {
  if (b.minutes) {
    const h = Math.floor(b.minutes / 60), m = b.minutes % 60;
    return h ? `${h}h ${m}m` : `${m}m`;
  }
  if (b.pages) return `${nf.format(b.pages)} pages`;
  return "";
}

function loanText(l) {
  const wait = l.held ? `waited ${fmtDays(l.waitDays)} on hold, ` : "";
  switch (l.status) {
    case "returned": return `${wait}returned after ${fmtDays(l.days)}`;
    case "active": return `${wait}on loan, ${fmtDays(l.days)} so far`;
    default: return `${wait}kept ${fmtDays(l.days)} (loan ran out)`;
  }
}

const hours = (min) => Math.round(min / 60);

// extremes returns the longest and shortest books by minutes (audiobooks) or
// pages (ebooks), counting only books whose length is known. Null if fewer than two.
function extremes(books, field) {
  const known = books.filter((b) => b[field] > 0);
  if (known.length < 2) return null;
  const sorted = [...known].sort((a, b) => b[field] - a[field]);
  return { longest: sorted[0], shortest: sorted[sorted.length - 1] };
}

const fmtMinutes = (m) => fmtLength({ minutes: m });

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

// ---- state -----------------------------------------------------------------

const pickKey = (year) => `libby-pick-${year}`;
const savePick = () => store.set(pickKey(pick.year), pick);

// firstAuthorSurname turns "Brandon Sanderson, Janci Patterson" into "sanderson".
function firstAuthorSurname(author) {
  const first = (author || "").split(",")[0].trim();
  return (first.split(/\s+/).pop() || "").toLowerCase();
}

const sortTitle = (t) => (t || "").replace(/^(the|a|an)\s+/i, "");
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function sortBooks(books, sort) {
  const list = [...books];
  switch (sort) {
    case "title":
      return list.sort((a, b) => collator.compare(sortTitle(a.title), sortTitle(b.title)));
    case "author":
      return list.sort((a, b) => collator.compare(firstAuthorSurname(a.author), firstAuthorSurname(b.author))
        || collator.compare(a.author, b.author)
        || collator.compare(sortTitle(a.title), sortTitle(b.title)));
    default: // recent: last borrowed or returned first
      return list.sort((a, b) => b.last - a.last);
  }
}

function defaultCovers(books) {
  return sortBooks(books, "recent").slice(0, DEFAULT_COVERS).map((b) => b.key);
}

function showYear(year) {
  const saved = store.get(pickKey(year));
  pick = {
    year,
    sort: ["recent", "title", "author"].includes(saved?.sort) ? saved.sort : "recent",
    covers: Array.isArray(saved?.covers) ? saved.covers : null,
    count: saved?.count ?? "all",
    dnf: Array.isArray(saved?.dnf) ? saved.dnf : [],
    square: Array.isArray(saved?.square) ? saved.square : [],
    bgCover: typeof saved?.bgCover === "string" ? saved.bgCover : "",
  };
  $("sort").value = pick.sort;
  $("search").value = "";
  refresh();
}

// refresh recomputes stats (DNF changes them) and re-renders everything.
function refresh() {
  stats = libby.stats(pick.year, pick.dnf);
  if (stats.error) return setStatus(stats.error, true);
  stats.books ||= [];
  stats.dnf ||= [];
  const keys = new Set(stats.books.map((b) => b.key));
  pick.dnf = pick.dnf.filter((k) => keys.has(k) || stats.dnf.some((b) => b.key === k));
  pick.covers = pick.covers ? pick.covers.filter((k) => keys.has(k)) : defaultCovers(stats.books);
  if (pick.count !== "all" && !(pick.count >= 1)) pick.count = "all";
  if (pick.bgCover && !keys.has(pick.bgCover)) pick.bgCover = "";
  savePick();
  renderStats(stats);
  renderBgCovers();
  renderCovers();
  renderBooks();
  renderDNF();
  updatePriceBar();
  scheduleDraw();
}

const bookMap = () => new Map([...stats.books, ...stats.dnf].map((b) => [b.key, b]));

// coverBooks is what the image shows: the arranged covers, up to the count.
function coverBooks() {
  const byKey = bookMap();
  const n = pick.count === "all" ? MAX_COVERS : pick.count;
  return pick.covers.slice(0, n).map((k) => byKey.get(k)).filter(Boolean);
}

function setCovers(covers) {
  pick.covers = covers;
  savePick();
  renderCovers();
  updateBookMarks();
  scheduleDraw();
}

function toggleSquare(key) {
  pick.square = pick.square.includes(key) ? pick.square.filter((k) => k !== key) : [...pick.square, key];
  setCovers(pick.covers);
}

function toggleCover(key) {
  setCovers(pick.covers.includes(key) ? pick.covers.filter((k) => k !== key) : [...pick.covers, key]);
}

function setDNF(key, on) {
  pick.dnf = on ? [...new Set([...pick.dnf, key])] : pick.dnf.filter((k) => k !== key);
  if (on) pick.covers = pick.covers.filter((k) => k !== key);
  refresh();
}

// renderBgCovers fills the background-cover picker with the year's books.
function renderBgCovers() {
  const sel = $("bgCover");
  sel.replaceChildren(new Option("First cover on the image", ""),
    ...sortBooks(stats.books, "title").filter((b) => b.coverUrl).map((b) => new Option(b.title, b.key)));
  sel.value = pick.bgCover;
}

// bgBook is the cover the "one cover, blurred" background uses.
function bgBook(shown) {
  return (pick.bgCover && bookMap().get(pick.bgCover)) || shown[0] || stats.books[0];
}

// ---- stats tiles -----------------------------------------------------------

function renderStats(s) {
  const tiles = [[s.books.length, "titles borrowed"]];
  if (s.audiobooks && s.ebooks) tiles.push([s.audiobooks, "audiobooks"], [s.ebooks, "ebooks"]);
  if (s.audiobooks) tiles.push([s.metaReady ? nf.format(hours(s.minutesListened)) : "…",
    `hours listened${s.metaReady && s.knownMinutes < s.audiobooks ? ` (${s.knownMinutes} of ${s.audiobooks} known)` : ""}`]);
  if (s.ebooks) tiles.push([s.metaReady ? nf.format(s.pagesRead) : "…",
    `pages read${s.metaReady && s.knownPages < s.ebooks ? ` (${s.knownPages} of ${s.ebooks} known)` : ""}`]);
  for (const [field, kind] of [["minutes", "listen"], ["pages", "read"]]) {
    const x = extremes(s.books, field);
    if (!x) continue;
    const len = (b) => (field === "minutes" ? fmtMinutes(b.minutes) : `${nf.format(b.pages)} pp`);
    tiles.push([len(x.longest), `longest ${kind}: ${x.longest.title}`], [len(x.shortest), `shortest ${kind}: ${x.shortest.title}`]);
  }
  tiles.push(
    [s.topMonth || "—", "busiest month"],
    [s.returnedLoans ? fmtDays(s.avgDaysKept) : "—", s.returnedLoans ? `avg. before returning (${s.returnedLoans} returned)` : "no early returns"],
  );
  if (s.longestWait) tiles.push(
    [fmtDays(s.longestWait.days), `longest hold wait: ${s.longestWait.title}`],
    [fmtDays(s.avgWaitDays), `avg. hold wait (${s.heldLoans} ${s.heldLoans === 1 ? "hold" : "holds"})`],
  );
  const p = priceTotals(s.books);
  if (p.known) tiles.push([money(p.total, p.currency), `retail value (${p.known} of ${s.books.length} priced)`]);
  $("stats").replaceChildren(...tiles.map(([v, l]) => el("div", { className: "stat" },
    el("b", { textContent: v }), el("span", { textContent: l }))));
}

// ---- cover arranger --------------------------------------------------------

function renderCountOptions() {
  const sel = $("count");
  sel.innerHTML = "";
  sel.add(new Option(`All (${Math.min(pick.covers.length, MAX_COVERS)})`, "all"));
  const max = Math.min(MAX_COVERS, Math.max(pick.covers.length, typeof pick.count === "number" ? pick.count : 0));
  for (let i = 1; i <= max; i++) sel.add(new Option(`First ${i}`, i));
  sel.value = String(pick.count);
}

function renderCovers() {
  renderCountOptions();
  const byKey = bookMap();
  const limit = pick.count === "all" ? MAX_COVERS : pick.count;
  const list = $("covers");
  list.replaceChildren(...pick.covers.map((key, i) => {
    const b = byKey.get(key);
    const li = el("li", { tabIndex: 0, title: `${b.title}. Drag, or focus and use the arrow keys, to move.` });
    li.dataset.key = key;
    li.classList.toggle("over-limit", i >= limit);
    const remove = el("button", { type: "button", className: "remove", textContent: "×" });
    remove.setAttribute("aria-label", `Remove ${b.title} from the image`);
    remove.addEventListener("click", () => toggleCover(key));
    const square = pick.square.includes(key);
    li.classList.toggle("square", square);
    li.style.backgroundColor = b.color || "";
    li.style.setProperty("--cover", `url("${b.coverUrl.replace(/"/g, "%22")}")`); // used by .square
    const fix = el("button", { type: "button", className: "fix", textContent: "1:1" });
    fix.title = square ? "Showing as square art. Click to undo" : "Looks squished? Show it as square art";
    fix.setAttribute("aria-label", `Fix squished cover for ${b.title}`);
    fix.setAttribute("aria-pressed", String(square));
    fix.addEventListener("click", () => toggleSquare(key));
    li.append(el("img", { src: b.coverUrl, alt: b.title, draggable: false }), el("span", { className: "num", textContent: i + 1 }), remove, fix);
    return li;
  }));
  const shown = Math.min(pick.covers.length, limit);
  $("coverHint").textContent = pick.covers.length
    ? `${shown} cover${shown === 1 ? "" : "s"} on the image${pick.covers.length > shown ? `, ${pick.covers.length - shown} hidden by the limit` : ""}. Drag to rearrange.`
    : "No covers yet. Add books from the list below.";
}

$("count").addEventListener("change", () => {
  const v = $("count").value;
  pick.count = v === "all" ? "all" : Number(v);
  setCovers(pick.covers);
});
$("resetCovers").addEventListener("click", () => setCovers(defaultCovers(stats.books)));
$("clearCovers").addEventListener("click", () => setCovers([]));

// Pointer-based drag works for mouse, pen and touch alike.
let drag = null;
$("covers").addEventListener("pointerdown", (e) => {
  const li = e.target.closest("li");
  if (!li || e.target.closest("button") || e.button !== 0) return;
  drag = { li, x: e.clientX, y: e.clientY, active: false };
  li.setPointerCapture(e.pointerId);
});
$("covers").addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.active = true;
    drag.li.classList.add("dragging");
  }
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest("#covers li");
  if (!over || over === drag.li) return;
  const items = [...$("covers").children];
  if (items.indexOf(over) > items.indexOf(drag.li)) over.after(drag.li); else over.before(drag.li);
});
function endDrag() {
  if (!drag) return;
  const { li, active } = drag;
  drag = null;
  li.classList.remove("dragging");
  if (active) setCovers([...$("covers").children].map((x) => x.dataset.key));
}
$("covers").addEventListener("pointerup", endDrag);
$("covers").addEventListener("pointercancel", endDrag);

$("covers").addEventListener("keydown", (e) => {
  const li = e.target.closest("li");
  if (!li || e.target !== li) return;
  const delta = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
  if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); toggleCover(li.dataset.key); return; }
  if (!delta) return;
  e.preventDefault();
  const covers = [...pick.covers];
  const i = covers.indexOf(li.dataset.key), j = i + delta;
  if (j < 0 || j >= covers.length) return;
  [covers[i], covers[j]] = [covers[j], covers[i]];
  setCovers(covers);
  $("covers").querySelector(`[data-key="${CSS.escape(covers[j])}"]`)?.focus();
});

// ---- book list (for finding books) ----------------------------------------

function bookRow(b, actions) {
  const who = [b.author];
  if (b.narrators?.length) who.push(`narrated by ${b.narrators.join(", ")}`);
  const meta = [b.format, fmtLength(b)].filter(Boolean).join(", ");
  const title = el("div", { className: "title" },
    el("a", { href: b.url, target: "_blank", rel: "noopener", textContent: b.title }));
  if (b.borrows > 1) title.append(el("span", { className: "badge", textContent: `×${b.borrows}` }));
  const info = el("div", { className: "info" },
    title,
    el("small", { textContent: `${who.join(" · ")} · ${meta}` }),
    el("small", { textContent: b.loans.map(loanText).join("; ") }));
  if (b.titleId) info.append(priceRow(b));
  const li = el("li", {},
    el("img", { src: b.coverUrl, alt: "", loading: "lazy" }),
    info,
    el("div", { className: "actions" }, ...actions));
  li.dataset.key = b.key;
  return li;
}

// priceRow is a price box for one book: your own price, which overrides
// Apple's. Clearing it goes back to Apple's price.
function priceRow(b) {
  const apple = prices[b.titleId];
  const own = ownPrices[b.titleId];
  const input = el("input", { type: "number", min: 0, step: 0.01, inputMode: "decimal",
    value: own ?? "", placeholder: apple && !apple.none ? apple.price.toFixed(2) : "0.00" });
  input.setAttribute("aria-label", `Price for ${b.title}`);
  input.addEventListener("change", () => {
    const v = parseFloat(input.value);
    if (input.value.trim() === "" || !(v >= 0)) delete ownPrices[b.titleId];
    else ownPrices[b.titleId] = Math.round(v * 100) / 100;
    store.set("libby-own-prices", ownPrices);
    pricesChanged();
  });
  const note = own != null ? (apple && !apple.none ? `your price (Apple: ${money(apple.price, apple.currency, true)})` : "your price")
    : !apple ? "not looked up yet"
    : apple.none ? "not found on Apple, add your own"
    : "Apple price, type to change";
  const row = el("small", { className: `price-row${own == null && apple?.none ? " missing" : ""}` },
    el("label", {}, "$", input), ` ${note}`);
  if (apple && !apple.none && apple.url && own == null) {
    row.append(" · ", el("a", { href: apple.url, target: "_blank", rel: "noopener", textContent: "view" }));
  }
  return row;
}

function matches(b, q) {
  if (!q) return true;
  return [b.title, b.author, ...(b.narrators || [])].some((s) => (s || "").toLowerCase().includes(q));
}

function renderBooks() {
  const q = $("search").value.trim().toLowerCase();
  const books = sortBooks(stats.books, pick.sort).filter((b) => matches(b, q));
  if (!books.length) {
    $("books").replaceChildren(el("li", { className: "empty", textContent: stats.books.length ? "No books match." : "No borrows this year." }));
    return;
  }
  $("books").replaceChildren(...books.map((b) => {
    const add = el("button", { type: "button", className: "toggle-cover" });
    add.addEventListener("click", () => toggleCover(b.key));
    const dnf = el("button", { type: "button", className: "secondary small", textContent: "DNF", title: "Didn't finish: leave it out of every total" });
    dnf.setAttribute("aria-label", `Mark ${b.title} as did not finish`);
    dnf.addEventListener("click", () => setDNF(b.key, true));
    return bookRow(b, [add, dnf]);
  }));
  updateBookMarks();
}

// updateBookMarks shows which books are on the image without re-rendering the list.
function updateBookMarks() {
  const pos = new Map(pick.covers.map((k, i) => [k, i + 1]));
  for (const li of $("books").children) {
    const btn = li.querySelector(".toggle-cover");
    if (!btn) continue;
    const n = pos.get(li.dataset.key);
    li.classList.toggle("on-image", !!n);
    btn.textContent = n ? `#${n} ✓` : "+ Image";
    btn.className = `toggle-cover small ${n ? "" : "secondary"}`;
    btn.setAttribute("aria-label", n ? "Remove from image" : "Add to image");
    btn.title = n ? "On the image, click to remove" : "Add to the image";
  }
}

$("sort").addEventListener("change", () => {
  pick.sort = $("sort").value;
  savePick();
  renderBooks();
});
$("search").addEventListener("input", renderBooks);

function renderDNF() {
  $("dnfPanel").hidden = !stats.dnf.length;
  $("dnfList").replaceChildren(...stats.dnf.map((b) => {
    const undo = el("button", { type: "button", className: "secondary small", textContent: "Undo" });
    undo.setAttribute("aria-label", `Count ${b.title} again`);
    undo.addEventListener("click", () => setDNF(b.key, false));
    return bookRow(b, [undo]);
  }));
}

// ---- image ----------------------------------------------------------------

const imageCache = new Map();
function loadImage(url) {
  if (!url) return Promise.resolve(null);
  if (!imageCache.has(url)) {
    imageCache.set(url, new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous"; // Libby's CDN sends CORS headers, so the canvas stays exportable
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    }));
  }
  return imageCache.get(url);
}

// gridFor picks the column count that gives the biggest 3:4 tiles for n covers.
function gridFor(n, areaW, areaH, gap) {
  let best = { cols: 1, rows: 1, tw: 0 };
  for (let cols = 1; cols <= Math.max(n, 1); cols++) {
    const rows = Math.ceil(Math.max(n, 1) / cols);
    const tw = Math.min((areaW - (cols - 1) * gap) / cols, ((areaH - (rows - 1) * gap) / rows) * 3 / 4);
    if (tw > best.tw + 0.5) best = { cols, rows, tw };
  }
  return best;
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

// mood mixes the covers' colors into a dark, saturated background tone.
function mood(books) {
  const cols = books.slice(0, 8).map((b) => hexToRgb(b.color)).filter(Boolean);
  const [r, g, b] = cols.length
    ? cols.reduce((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2]], [0, 0, 0]).map((v) => v / cols.length)
    : [90, 30, 70];
  const k = 120 / Math.max(r, g, b, 1); // normalize brightness so it's never muddy or blown out
  return [r * k, g * k, b * k].map((v) => Math.round(Math.min(255, v)));
}

function fitText(ctx, text, maxWidth, size, weight, family) {
  let s = size;
  do {
    ctx.font = `${weight} ${s}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return text;
    s -= 2;
  } while (s > size * 0.6);
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxWidth) t = t.slice(0, -1);
  return t + "…";
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

let drawTimer = 0;
function scheduleDraw() {
  clearTimeout(drawTimer);
  drawTimer = setTimeout(() => drawImage(stats, coverBooks()), 60);
}

// blurredCover paints img over the whole canvas, heavily blurred. It shrinks
// the image to a few pixels and scales it back up, which blurs the same in
// every browser (canvas filter support varies).
function blurredCover(ctx, img) {
  const steps = [[9, 16], [36, 64]];
  let src = img;
  for (const [w, h] of steps) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const cx = c.getContext("2d");
    cx.imageSmoothingQuality = "high";
    // cover-fit the source into this step's portrait shape
    const sw = src.width, sh = src.height, sc = Math.max(w / sw, h / sh);
    cx.drawImage(src, (w - sw * sc) / 2, (h - sh * sc) / 2, sw * sc, sh * sc);
    src = c;
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, W, H);
}

// booksPerMonth averages over the months so far when the year isn't over.
function booksPerMonth(s) {
  const now = new Date();
  const months = now.getFullYear() === s.year ? now.getMonth() + 1 : 12;
  return Math.round((s.books.length / months) * 10) / 10;
}

// tagline is the line under the headline word, as chosen in the options.
// Choices that don't fit the year (no listening time, say) fall back to automatic.
function tagline(s, mode, plural) {
  const days = Math.round(s.minutesListened / 1440);
  const h = hours(s.minutesListened);
  const authors = new Set(s.books.flatMap((b) => (b.author || "").split(",").map((a) => a.trim()).filter(Boolean))).size;
  const lines = {
    nonstop: days >= 1 ? `${days} ${plural(days, "day")} of nonstop listening` : "",
    formats: [s.audiobooks && `${s.audiobooks} ${plural(s.audiobooks, "audiobook")}`,
      s.ebooks && `${s.ebooks} ${plural(s.ebooks, "ebook")}`].filter(Boolean).join(" · "),
    hours: h ? `${nf.format(h)} ${plural(h, "hour")} of listening` : "",
    authors: authors ? `by ${authors} ${plural(authors, "author")}` : "",
    perMonth: `${booksPerMonth(s)} ${booksPerMonth(s) === 1 ? "book" : "books"} a month`,
    custom: options.taglineText.trim(),
    none: "",
  };
  if (options.tagline in lines && (lines[options.tagline] || options.tagline === "none")) return lines[options.tagline];
  if (mode === "mixed") return lines.formats;
  if (mode === "audio") return lines.nonstop || "listened on Libby";
  return "read on Libby";
}

let drawToken = 0;
async function drawImage(s, shown) {
  const token = ++drawToken;
  const books = s.books;
  await Promise.all([
    document.fonts.load("800 100px Fraunces"),
    document.fonts.load("600 40px Fraunces"),
    document.fonts.load("700 40px Inter"),
    document.fonts.load("400 40px Inter"),
  ]).catch(() => {});
  const bgFrom = options.bg === "cover" ? bgBook(shown) : null;
  const [imgs, bgImg] = await Promise.all([
    Promise.all(shown.map((b) => loadImage(b.coverUrl))),
    loadImage(bgFrom?.coverUrl),
  ]);
  if (token !== drawToken) return; // something changed meanwhile; a newer draw is coming

  const ctx = $("canvas").getContext("2d");
  const serif = "Fraunces, Georgia, serif", sans = "Inter, system-ui, sans-serif";
  const M = 60; // margin

  // background
  if (bgImg) {
    blurredCover(ctx, bgImg);
    const shade = ctx.createLinearGradient(0, 0, 0, H); // keep the white text readable
    shade.addColorStop(0, "rgba(10,8,12,.35)");
    shade.addColorStop(0.5, "rgba(10,8,12,.55)");
    shade.addColorStop(1, "rgba(10,8,12,.85)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, W, H);
  } else {
    const [top, bottom] = options.bg === "custom"
      ? [options.bg1, options.bg2]
      : [`rgb(${mood(shown.length ? shown : books).join(",")})`, "#0d0b10"];
    const bg = ctx.createLinearGradient(0, 0, W * 0.4, H);
    bg.addColorStop(0, top);
    bg.addColorStop(1, bottom);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
  }
  const glow = ctx.createRadialGradient(W * 0.85, 120, 0, W * 0.85, 120, 700);
  glow.addColorStop(0, "rgba(255,255,255,.16)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // The layout adapts to what was borrowed: only audiobooks, only ebooks, or both.
  const mode = s.audiobooks && !s.ebooks ? "audio" : s.ebooks && !s.audiobooks ? "read" : "mixed";
  const plural = (n, word) => `${word}${n === 1 ? "" : "s"}`;

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = "rgba(255,255,255,.75)";
  ctx.font = `700 34px ${sans}`;
  ctx.letterSpacing = "8px";
  ctx.fillText(`MY ${s.year} IN LIBBY`, M, 120);
  ctx.letterSpacing = "0px";

  // headline number
  ctx.fillStyle = "#fff";
  ctx.font = `800 230px ${serif}`;
  const num = String(books.length);
  ctx.fillText(num, M - 6, 345);
  const numW = ctx.measureText(num).width;
  const tx = M + numW + 24;
  const word = { audio: plural(books.length, "audiobook"), read: plural(books.length, "ebook"), mixed: plural(books.length, "book") }[mode];
  const sub = books.length ? tagline(s, mode, plural) : "borrowed";
  ctx.fillText(fitText(ctx, word, W - M - tx, 56, 600, serif), tx, sub ? 260 : 290);
  ctx.fillStyle = "rgba(255,255,255,.7)";
  if (sub) ctx.fillText(fitText(ctx, sub, W - M - tx, 34, 400, sans), tx, 320);

  // amounts: hours listened / pages read, with averages when there's only one kind
  const amounts = [];
  const avgMin = s.knownMinutes ? s.minutesListened / s.knownMinutes : 0;
  const avgPages = s.knownPages ? Math.round(s.pagesRead / s.knownPages) : 0;
  if (s.minutesListened) amounts.push([nf.format(hours(s.minutesListened)), "hours listened"]);
  if (s.pagesRead) amounts.push([nf.format(s.pagesRead), "pages read"]);
  if (mode === "audio" && s.knownMinutes > 1) amounts.push([`${Math.round(avgMin / 6) / 10}`, "hours per book"]);
  if (mode === "read" && s.knownPages > 1) amounts.push([nf.format(avgPages), "pages per book"]);
  let ax = M;
  amounts.forEach(([n, label], i) => {
    if (i) {
      ctx.fillStyle = "rgba(255,255,255,.35)";
      ctx.font = `400 40px ${sans}`;
      ctx.fillText("·", ax + 8, 442);
      ax += 52;
    }
    ctx.fillStyle = "#fff";
    ctx.font = `800 64px ${serif}`;
    ctx.fillText(n, ax, 445);
    ax += ctx.measureText(n).width + 14;
    ctx.fillStyle = "rgba(255,255,255,.75)";
    ctx.font = `400 32px ${sans}`;
    ctx.fillText(label, ax, 443);
    ax += ctx.measureText(label).width;
  });

  // The bottom holds the sections that are switched on, in the chosen order,
  // two per row; the cover grid gets whatever space is left above them.
  const topN = Number(options.topN) || 3;
  const lineH = topN >= 10 ? 46 : topN >= 5 ? 50 : 54;
  const secondList = mode === "read" ? s.topPublishers : s.topNarrators;
  const listH = (list) => 60 + (Math.max(1, Math.min(topN, list?.length || 0)) - 1) * lineH + 24;
  const on = new Set(options.sections.filter((x) => x.on).map((x) => x.id));
  const ls = !(on.has("longest") || on.has("shortest")) ? null
    : mode === "read" ? extremes(books, "pages")
    : mode === "audio" ? extremes(books, "minutes")
    : s.audiobooks >= s.ebooks ? extremes(books, "minutes") ?? extremes(books, "pages")
    : extremes(books, "pages") ?? extremes(books, "minutes");
  const heights = {
    authors: listH(s.topAuthors),
    narrators: listH(secondList),
    longest: ls ? 120 : 0, // needs two books of known length
    shortest: ls ? 120 : 0,
    month: 146,
    fastest: 120,
    wait: s.longestWait ? 120 : 0, // only when a borrow followed a hold
    value: priceTotals(books).known ? 120 : 0, // only once prices are looked up
  };
  const cells = options.sections.filter((x) => x.on && heights[x.id]).map((x) => ({ id: x.id, h: heights[x.id] }));
  const rowsOf = [];
  for (let i = 0; i < cells.length; i += 2) rowsOf.push(cells.slice(i, i + 2));
  const secGap = 56;
  const stackH = rowsOf.reduce((t, r) => t + Math.max(...r.map((c) => c.h)), 0) + secGap * Math.max(0, rowsOf.length - 1);
  const bottomTop = H - 76 - stackH;

  // cover grid
  const gap = 18, gridTop = amounts.length ? 495 : 420;
  const gridBottom = cells.length ? bottomTop - 66 : H - 110;
  const areaW = W - 2 * M, areaH = gridBottom - gridTop;
  const { cols, rows, tw } = gridFor(shown.length, areaW, areaH, gap);
  const th = tw * 4 / 3;
  const gridH = rows * th + (rows - 1) * gap;
  const gy = gridTop + (areaH - gridH) / 2;
  shown.forEach((book, i) => {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? shown.length - row * cols : cols; // center a short last row
    const rowW = inRow * tw + (inRow - 1) * gap;
    const x = (W - rowW) / 2 + (i % cols) * (tw + gap);
    const y = gy + row * (th + gap);
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.45)";
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = book.color || "#333";
    roundRect(ctx, x, y, tw, th, 12);
    ctx.fill();
    ctx.restore();
    ctx.save();
    roundRect(ctx, x, y, tw, th, 12);
    ctx.clip();
    const img = imgs[i];
    if (img && pick.square.includes(book.key)) {
      // Square art that the CDN squeezed into 3:4: draw it back at 1:1, filling
      // the tile's height and cropping the sides (the tile clip does the crop).
      ctx.drawImage(img, x + (tw - th) / 2, y, th, th);
    } else if (img) {
      const sc = Math.max(tw / img.width, th / img.height); // cover-fit
      const iw = img.width * sc, ih = img.height * sc;
      ctx.drawImage(img, x + (tw - iw) / 2, y + (th - ih) / 2, iw, ih);
    } else {
      ctx.fillStyle = "#fff";
      const fs = Math.round(tw / 8);
      ctx.fillText(fitText(ctx, book.title, tw - 20, fs, 600, serif), x + 10, y + th / 2);
    }
    ctx.restore();
  });
  if (books.length > shown.length && shown.length) {
    ctx.fillStyle = "rgba(255,255,255,.7)";
    ctx.font = `400 30px ${sans}`;
    ctx.textAlign = "right";
    ctx.fillText(`+ ${books.length - shown.length} more`, W - M, Math.min(gy + gridH + 44, gridBottom + 40));
    ctx.textAlign = "left";
  }

  // bottom stats: authors | narrators, then busiest month | fastest finish
  const colW = (W - 2 * M - 40) / 2, rx = M + colW + 40;
  const label = (t, x, y) => {
    ctx.fillStyle = "rgba(255,255,255,.6)";
    ctx.font = `700 24px ${sans}`;
    ctx.letterSpacing = "5px";
    ctx.fillText(t, x, y);
    ctx.letterSpacing = "0px";
  };
  // ranked draws a top-N list; value(item) optionally adds a right-aligned figure.
  const nameSize = topN >= 10 ? 30 : topN >= 5 ? 34 : 36;
  const ranked = (title, list, x, y, empty, value) => {
    label(title, x, y);
    if (!list.length) {
      ctx.fillStyle = "rgba(255,255,255,.5)";
      ctx.font = `400 30px ${sans}`;
      ctx.fillText(empty, x, y + 60);
      return;
    }
    list.slice(0, topN).forEach((a, i) => {
      const ly = y + 60 + i * lineH;
      ctx.fillStyle = "rgba(255,255,255,.45)";
      ctx.font = `600 ${nameSize - 2}px ${serif}`;
      ctx.fillText(String(i + 1), x, ly);
      let vw = 0;
      const v = value?.(a);
      if (v) {
        ctx.fillStyle = "rgba(255,255,255,.6)";
        ctx.font = `400 ${nameSize - 8}px ${sans}`;
        ctx.textAlign = "right";
        ctx.fillText(v, x + colW, ly);
        ctx.textAlign = "left";
        vw = ctx.measureText(v).width + 16;
      }
      ctx.fillStyle = "#fff";
      const numW = topN >= 10 ? 48 : 38;
      ctx.fillText(fitText(ctx, a.name, colW - numW - vw, nameSize, 600, serif), x + numW, ly);
    });
  };

  const bookCount = options.authorCounts ? (a) => `${a.count} ${plural(a.count, "book")}` : null;
  const narratorTime = options.narratorHours
    ? (a) => (a.minutes ? (a.minutes >= 60 ? `${hours(a.minutes)}h` : `${a.minutes}m`) : "")
    : null;
  const isMin = ls && ls.longest.minutes > 0 && !(ls.longest.pages > 0);
  const lenText = (b) => (isMin ? fmtMinutes(b.minutes) : `${nf.format(b.pages)} pages`);
  const extreme = (t, b, x, y) => {
    label(`${t} ${isMin ? "LISTEN" : "READ"}`, x, y);
    ctx.fillStyle = "#fff";
    ctx.fillText(fitText(ctx, b.title, colW, 40, 600, serif), x, y + 56);
    ctx.fillStyle = "rgba(255,255,255,.7)";
    ctx.fillText(fitText(ctx, lenText(b), colW, 30, 400, sans), x, y + 100);
  };
  const drawers = {
    authors: (x, y) => ranked("TOP AUTHORS", s.topAuthors || [], x, y, "—", bookCount),
    narrators: (x, y) => mode === "read"
      ? ranked("TOP PUBLISHERS", s.topPublishers || [], x, y, "—", bookCount)
      : ranked("TOP NARRATORS", s.topNarrators || [], x, y, s.metaReady ? "Not listed" : "Looking up…", narratorTime),
    longest: (x, y) => extreme("LONGEST", ls.longest, x, y),
    shortest: (x, y) => extreme("SHORTEST", ls.shortest, x, y),
    month: (x, y) => {
      label("BUSIEST MONTH", x, y);
      ctx.fillStyle = "#fff";
      ctx.font = `600 42px ${serif}`;
      ctx.fillText(s.topMonth || "—", x, y + 58);
      const max = Math.max(...s.months, 1);
      const barsY = y + 120, barsH = 50, bw = (colW - 11 * 8) / 12;
      s.months.forEach((n, i) => {
        const h = Math.max(4, (n / max) * barsH);
        const bx = x + i * (bw + 8);
        ctx.fillStyle = n === max ? "#fff" : "rgba(255,255,255,.4)";
        roundRect(ctx, bx, barsY - h, bw, h, 4);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,.55)";
        ctx.font = `400 18px ${sans}`;
        ctx.textAlign = "center";
        ctx.fillText(MONTHS[i][0], bx + bw / 2, barsY + 26);
        ctx.textAlign = "left";
      });
    },
    fastest: (x, y) => {
      // With no early returns there's no fastest finish; books a month fills in.
      const [t, big, small] = s.fastest
        ? ["FASTEST FINISH", s.fastest.title,
          `returned in ${fmtDays(s.fastest.days)}${s.returnedLoans > 1 ? ` · avg. ${fmtDays(s.avgDaysKept)}` : ""}`]
        : ["BOOKS A MONTH", String(booksPerMonth(s)), "on average"];
      label(t, x, y);
      ctx.fillStyle = "#fff";
      ctx.fillText(fitText(ctx, big, colW, 42, 600, serif), x, y + 58);
      ctx.fillStyle = "rgba(255,255,255,.7)";
      ctx.fillText(fitText(ctx, small, colW, 30, 400, sans), x, y + 106);
    },
    wait: (x, y) => {
      const w = s.longestWait;
      label("LONGEST WAIT", x, y);
      ctx.fillStyle = "#fff";
      ctx.fillText(fitText(ctx, w.title, colW, 42, 600, serif), x, y + 58);
      ctx.fillStyle = "rgba(255,255,255,.7)";
      const avg = s.heldLoans > 1 ? ` · avg. ${fmtDays(s.avgWaitDays)}` : "";
      ctx.fillText(fitText(ctx, `${fmtDays(w.days)} on hold${avg}`, colW, 30, 400, sans), x, y + 106);
    },
    value: (x, y) => {
      const p = priceTotals(books);
      label("RETAIL VALUE", x, y);
      ctx.fillStyle = "#fff";
      ctx.fillText(fitText(ctx, money(p.total, p.currency), colW, 42, 600, serif), x, y + 58);
      ctx.fillStyle = "rgba(255,255,255,.7)";
      const part = p.known < books.length ? ` · ${p.known} of ${books.length} priced` : "";
      ctx.fillText(fitText(ctx, `saved by borrowing${part}`, colW, 30, 400, sans), x, y + 106);
    },
  };
  let y = bottomTop;
  for (const row of rowsOf) {
    row.forEach((c, i) => drawers[c.id](i ? rx : M, y));
    y += Math.max(...row.map((c) => c.h)) + secGap;
  }

  ctx.fillStyle = "rgba(255,255,255,.45)";
  const foot = [];
  if (options.borrows) foot.push(`${nf.format(s.totalBorrows)} ${plural(s.totalBorrows, "borrow")}`);
  if (options.library && s.libraries?.length) foot.push(s.libraries[0].name);
  ctx.fillText(fitText(ctx, foot.join(" · "), W - 2 * M, 24, 400, sans), M, H - 40);
}

// ---- retail prices (Apple's iTunes Search API) -----------------------------
// Prices come from the US Apple Books store: ebooks by ISBN, then by title and
// author; audiobooks by title and author. The page first makes one test request
// (a fixed search, none of your books) to see whether the browser can reach
// the API at all: with fetch if Apple sends CORS headers, else with JSONP.
// Books are only sent to Apple when you press the button.

const APPLE = "https://itunes.apple.com/";
const APPLE_GAP_MS = 3200; // Apple allows roughly 20 requests a minute
let prices = store.get("libby-prices") || {}; // titleId -> {price, currency, name, url} | {none: true}
let ownPrices = store.get("libby-own-prices") || {}; // titleId -> number you typed; overrides Apple
let appleVia = null; // "fetch" | "jsonp" once the check passes
let appleError = "";
let priceRun = null; // {stop} while looking up
let lastApple = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let jsonpSeq = 0;
function jsonp(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const cb = `__apple${++jsonpSeq}`;
    const script = document.createElement("script");
    const done = (fn, v) => {
      clearTimeout(timer);
      window[cb] = () => {}; // a late reply after a timeout is ignored
      script.remove();
      fn(v);
    };
    const timer = setTimeout(() => done(reject, new Error("timed out")), timeout);
    window[cb] = (data) => done(resolve, data);
    script.onerror = () => done(reject, new Error("request blocked or failed"));
    script.src = `${url}&callback=${cb}`;
    document.head.append(script);
  });
}

async function appleGet(path) {
  const wait = lastApple + APPLE_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastApple = Date.now();
  const url = APPLE + path;
  if (appleVia === "jsonp") return jsonp(url);
  const r = await fetch(url);
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  return r.json();
}

async function checkApple() {
  const errors = [];
  for (const via of ["fetch", "jsonp"]) {
    appleVia = via;
    lastApple = 0;
    try {
      const data = await appleGet("search?term=pride+and+prejudice&media=ebook&entity=ebook&limit=1&country=US");
      if (!Array.isArray(data?.results)) throw new Error("unexpected response");
      appleError = "";
      return updatePriceBar();
    } catch (e) {
      errors.push(`${via}: ${e.message}`);
    }
  }
  appleVia = null;
  appleError = errors.join("; ");
  updatePriceBar();
}

const normTitle = (t) => (t || "").toLowerCase()
  .replace(/\s*[:(\[].*$/, "") // drop subtitles and "(Unabridged)"
  .replace(/^(the|a|an)\s+/, "")
  .replace(/[^a-z0-9]+/g, " ").trim();

// lookupPrice finds a book's Apple price. Search matches must have the same
// title (ignoring subtitles), so a near miss is left unpriced, not mispriced.
async function lookupPrice(b) {
  const media = b.format === "audiobook" ? "audiobook" : "ebook";
  const want = normTitle(b.title);
  const priceOf = (r) => r.collectionPrice ?? r.price;
  let hits = [];
  if (media === "ebook" && b.isbn) {
    hits = ((await appleGet(`lookup?isbn=${encodeURIComponent(b.isbn)}&country=US`)).results || [])
      .filter((r) => typeof priceOf(r) === "number");
  }
  if (!hits.length) {
    const author = (b.author || "").split(",")[0].trim();
    const term = encodeURIComponent(`${b.title.replace(/\s*[:(].*$/, "")} ${author}`.trim());
    hits = ((await appleGet(`search?term=${term}&media=${media}&entity=${media}&limit=10&country=US`)).results || [])
      .filter((r) => {
        const n = normTitle(r.collectionName || r.trackName);
        return n && typeof priceOf(r) === "number" && (n === want || n.startsWith(want + " ") || want.startsWith(n + " "));
      });
  }
  const r = hits[0];
  if (!r) return { none: true };
  return { price: priceOf(r), currency: r.currency || "USD", name: r.collectionName || r.trackName, url: r.collectionViewUrl || r.trackViewUrl };
}

function priceTotals(books) {
  let total = 0, known = 0, currency = "USD";
  for (const b of books) {
    const own = ownPrices[b.titleId];
    const p = prices[b.titleId];
    if (own != null) { total += own; known++; }
    else if (p && !p.none) { total += p.price; known++; currency = p.currency || currency; }
  }
  return { total, known, currency };
}

// Books with no price from Apple and none of your own.
const missingPrices = () => (stats?.books || [])
  .filter((b) => b.titleId && prices[b.titleId]?.none && ownPrices[b.titleId] == null);

function money(n, currency = "USD", cents = false) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: cents ? 2 : 0 }).format(n);
  } catch {
    return `$${Math.round(n)}`;
  }
}

const unpriced = () => (stats?.books || []).filter((b) => b.titleId && !prices[b.titleId]);

function updatePriceBar(progress) {
  const bar = $("prices"), go = $("pricesGo");
  bar.classList.remove("checking", "ok", "bad");
  if (appleError) {
    bar.classList.add("bad");
    $("pricesTitle").textContent = "Apple price lookup isn't working here";
    $("pricesDetail").textContent = `The browser couldn't reach Apple's search API (${appleError}).`;
    go.hidden = true;
    return;
  }
  if (!appleVia) {
    bar.classList.add("checking");
    go.hidden = true;
    return;
  }
  bar.classList.add("ok");
  const books = stats?.books || [];
  const p = priceTotals(books);
  const todo = unpriced().length;
  $("pricesTitle").textContent = progress
    || (p.known ? `About ${money(p.total, p.currency)} at retail for ${stats.year}` : "Apple price lookup works");
  const mins = Math.max(1, Math.ceil((todo * APPLE_GAP_MS * 1.2) / 60000));
  const missing = missingPrices();
  $("pricesDetail").textContent = !stats ? `Connected (${appleVia}). Load your timeline to look up prices.`
    : priceRun ? `Apple allows about 20 lookups a minute. Prices are saved as they come in.`
    : todo ? `${p.known} of ${books.length} priced. Looking up ${todo} more sends their titles to Apple and takes about ${mins} min.`
    : missing.length ? `${p.known} of ${books.length} priced. Not found on Apple: ${missing.map((b) => b.title).join(", ")}. `
      + `Add your own price in the Books list below.`
    : `${p.known} of ${books.length} books priced. Type in the Books list to change any price.`;
  go.hidden = !stats || (!todo && !priceRun);
  go.textContent = priceRun ? "Stop" : p.known ? `Look up ${todo} more` : "Look up prices";
}

function pricesChanged() {
  renderStats(stats);
  renderBooks();
  scheduleDraw();
}

$("pricesGo").addEventListener("click", async () => {
  if (priceRun) { priceRun.stop = true; return; }
  const run = priceRun = { stop: false };
  const todo = unpriced();
  let done = 0, failures = 0;
  for (const b of todo) {
    if (run.stop || pick.year !== stats.year) break;
    updatePriceBar(`Looking up prices… ${done} of ${todo.length}`);
    try {
      prices[b.titleId] = await lookupPrice(b);
      store.set("libby-prices", prices);
      failures = 0;
      pricesChanged();
    } catch (e) {
      // A 403/429 (or repeated JSONP failures) means Apple is throttling us.
      if (e.status === 403 || e.status === 429 || ++failures >= 3) {
        priceRun = null;
        updatePriceBar(`Apple stopped answering after ${done} lookups (${e.message}). Try again in a minute.`);
        return;
      }
    }
    done++;
  }
  priceRun = null;
  updatePriceBar();
});

checkApple();

// ---- export ----------------------------------------------------------------

function canvasBlob() {
  return new Promise((resolve) => $("canvas").toBlob(resolve, "image/png"));
}

$("download").addEventListener("click", async () => {
  const blob = await canvasBlob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `libby-${stats?.year ?? "review"}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

if (navigator.canShare) {
  $("share").hidden = false;
  $("share").addEventListener("click", async () => {
    const file = new File([await canvasBlob()], `libby-${stats.year}.png`, { type: "image/png" });
    if (navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: `My ${stats.year} in Libby` }).catch(() => {});
    }
  });
}
