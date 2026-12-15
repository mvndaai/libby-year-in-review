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
// pick is the per-year state:
// { year, sort: "recent"|"title"|"author", covers: [key] (image order), count: "all"|number, dnf: [key] }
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

// ---- boot wasm -------------------------------------------------------------

const go = new Go();
window.addEventListener("libby-ready", () => {
  $("usePaste").disabled = false;
  $("usePaste").textContent = "Make my review";
  $("file").disabled = false;
  const saved = store.get("libby-export");
  if (typeof saved === "string" && saved) loadText(saved, true);
});
WebAssembly.instantiateStreaming(fetch("main.wasm"), go.importObject)
  .then((r) => go.run(r.instance))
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
  switch (l.status) {
    case "returned": return `returned after ${fmtDays(l.days)}`;
    case "active": return `on loan, ${fmtDays(l.days)} so far`;
    default: return `kept ${fmtDays(l.days)} (loan ran out)`;
  }
}

const hours = (min) => Math.round(min / 60);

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
  savePick();
  renderStats(stats);
  renderCovers();
  renderBooks();
  renderDNF();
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

function toggleCover(key) {
  setCovers(pick.covers.includes(key) ? pick.covers.filter((k) => k !== key) : [...pick.covers, key]);
}

function setDNF(key, on) {
  pick.dnf = on ? [...new Set([...pick.dnf, key])] : pick.dnf.filter((k) => k !== key);
  if (on) pick.covers = pick.covers.filter((k) => k !== key);
  refresh();
}

// ---- stats tiles -----------------------------------------------------------

function renderStats(s) {
  const tiles = [
    [s.books.length, "titles borrowed"],
    [s.audiobooks, "audiobooks"],
    [s.ebooks, "ebooks"],
  ];
  if (s.audiobooks) tiles.push([s.metaReady ? nf.format(hours(s.minutesListened)) : "…",
    `hours listened${s.metaReady && s.knownMinutes < s.audiobooks ? ` (${s.knownMinutes} of ${s.audiobooks} known)` : ""}`]);
  if (s.ebooks) tiles.push([s.metaReady ? nf.format(s.pagesRead) : "…",
    `pages read${s.metaReady && s.knownPages < s.ebooks ? ` (${s.knownPages} of ${s.ebooks} known)` : ""}`]);
  tiles.push(
    [s.topMonth || "—", "busiest month"],
    [s.returnedLoans ? fmtDays(s.avgDaysKept) : "—", s.returnedLoans ? `avg. before returning (${s.returnedLoans} returned)` : "no early returns"],
  );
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
    li.append(el("img", { src: b.coverUrl, alt: b.title, draggable: false }), el("span", { className: "num", textContent: i + 1 }), remove);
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
  const li = el("li", {},
    el("img", { src: b.coverUrl, alt: "", loading: "lazy" }),
    el("div", { className: "info" },
      title,
      el("small", { textContent: `${who.join(" · ")} · ${meta}` }),
      el("small", { textContent: b.loans.map(loanText).join("; ") })),
    el("div", { className: "actions" }, ...actions));
  li.dataset.key = b.key;
  return li;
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
  const imgs = await Promise.all(shown.map((b) => loadImage(b.coverUrl)));
  if (token !== drawToken) return; // something changed meanwhile; a newer draw is coming

  const ctx = $("canvas").getContext("2d");
  const [r, g, b] = mood(shown.length ? shown : books);
  const serif = "Fraunces, Georgia, serif", sans = "Inter, system-ui, sans-serif";
  const M = 60; // margin

  // background
  const bg = ctx.createLinearGradient(0, 0, W * 0.4, H);
  bg.addColorStop(0, `rgb(${r},${g},${b})`);
  bg.addColorStop(1, "#0d0b10");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.85, 120, 0, W * 0.85, 120, 700);
  glow.addColorStop(0, "rgba(255,255,255,.16)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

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
  ctx.font = `600 56px ${serif}`;
  ctx.fillText(books.length === 1 ? "book" : "books", tx, 260);
  ctx.fillStyle = "rgba(255,255,255,.7)";
  const sub = [];
  if (s.audiobooks) sub.push(`${s.audiobooks} audiobook${s.audiobooks === 1 ? "" : "s"}`);
  if (s.ebooks) sub.push(`${s.ebooks} ebook${s.ebooks === 1 ? "" : "s"}`);
  ctx.fillText(fitText(ctx, sub.join(" · ") || "borrowed", W - M - tx, 34, 400, sans), tx, 320);

  // hours listened · pages read
  const amounts = [];
  if (s.minutesListened) amounts.push([nf.format(hours(s.minutesListened)), "hours listened"]);
  if (s.pagesRead) amounts.push([nf.format(s.pagesRead), "pages read"]);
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

  // cover grid
  const gap = 18, gridTop = amounts.length ? 500 : 420, gridBottom = 1350;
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
    if (img) {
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
  const ranked = (title, list, x, y, empty) => {
    label(title, x, y);
    if (!list.length) {
      ctx.fillStyle = "rgba(255,255,255,.5)";
      ctx.font = `400 30px ${sans}`;
      ctx.fillText(empty, x, y + 60);
      return;
    }
    list.slice(0, 3).forEach((a, i) => {
      const ly = y + 60 + i * 54;
      ctx.fillStyle = "rgba(255,255,255,.45)";
      ctx.font = `600 34px ${serif}`;
      ctx.fillText(String(i + 1), x, ly);
      ctx.fillStyle = "#fff";
      ctx.fillText(fitText(ctx, a.name, colW - 44, 36, 600, serif), x + 38, ly);
    });
  };

  const row1 = 1440;
  ranked("TOP AUTHORS", s.topAuthors || [], M, row1, "—");
  ranked("TOP NARRATORS", s.topNarrators || [], rx, row1,
    !s.metaReady ? "Looking up…" : s.audiobooks ? "Not listed" : "No audiobooks");

  const row2 = 1670;
  label("BUSIEST MONTH", M, row2);
  ctx.fillStyle = "#fff";
  ctx.font = `600 42px ${serif}`;
  ctx.fillText(s.topMonth || "—", M, row2 + 58);
  const max = Math.max(...s.months, 1);
  const barsY = row2 + 136, barsH = 56, bw = (colW - 11 * 8) / 12;
  s.months.forEach((n, i) => {
    const h = Math.max(4, (n / max) * barsH);
    const x = M + i * (bw + 8);
    ctx.fillStyle = n === max ? "#fff" : "rgba(255,255,255,.4)";
    roundRect(ctx, x, barsY - h, bw, h, 4);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.font = `400 18px ${sans}`;
    ctx.textAlign = "center";
    ctx.fillText(MONTHS[i][0], x + bw / 2, barsY + 26);
    ctx.textAlign = "left";
  });

  if (s.fastest) {
    label("FASTEST FINISH", rx, row2);
    ctx.fillStyle = "#fff";
    ctx.font = `600 42px ${serif}`;
    ctx.fillText(fitText(ctx, s.fastest.title, colW, 42, 600, serif), rx, row2 + 58);
    ctx.fillStyle = "rgba(255,255,255,.7)";
    const avg = s.returnedLoans > 1 ? ` · avg. ${fmtDays(s.avgDaysKept)}` : "";
    ctx.fillText(fitText(ctx, `returned in ${fmtDays(s.fastest.days)}${avg}`, colW, 30, 400, sans), rx, row2 + 106);
  } else {
    label("LIBRARY", rx, row2);
    ctx.fillStyle = "#fff";
    ctx.fillText(fitText(ctx, s.libraries?.[0]?.name || "—", colW, 42, 600, serif), rx, row2 + 58);
  }

  ctx.fillStyle = "rgba(255,255,255,.45)";
  const foot = [`${s.totalBorrows} borrows`];
  if (s.libraries?.length) foot.push(s.libraries[0].name);
  ctx.fillText(fitText(ctx, foot.join(" · "), W - 2 * M, 24, 400, sans), M, H - 50);
}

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
