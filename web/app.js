// UI glue: the Go wasm module (window.libby) parses the export and computes
// stats; this file handles the form, the book list, and drawing the image.
"use strict";

const $ = (id) => document.getElementById(id);
const W = 1080, H = 1920;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
let stats = null;

// ---- boot wasm -------------------------------------------------------------

const go = new Go();
window.addEventListener("libby-ready", () => {
  $("go").disabled = false;
  $("go").textContent = "Make my review";
  const fromQuery = new URLSearchParams(location.search).get("url");
  if (fromQuery) {
    $("link").value = fromQuery;
    loadFromLink(fromQuery);
  }
});
WebAssembly.instantiateStreaming(fetch("main.wasm"), go.importObject)
  .then((r) => go.run(r.instance))
  .catch((e) => setStatus("Could not start the app: " + e.message, true));

function setStatus(msg, isErr = false) {
  $("status").textContent = msg;
  $("status").classList.toggle("err", isErr);
}

// ---- inputs ----------------------------------------------------------------

$("linkForm").addEventListener("submit", (e) => {
  e.preventDefault();
  loadFromLink($("link").value);
});

$("file").addEventListener("change", async () => {
  const f = $("file").files[0];
  if (f) loadText(await f.text());
});

$("usePaste").addEventListener("click", () => loadText($("paste").value));

async function loadFromLink(link) {
  $("go").disabled = true;
  setStatus("Downloading your timeline…");
  try {
    const text = await libby.fetch(link);
    const url = new URL(location.href);
    url.searchParams.set("url", link.trim());
    history.replaceState(null, "", url);
    loadText(text);
  } catch (e) {
    setStatus(e.message, true);
  } finally {
    $("go").disabled = false;
  }
}

function loadText(text) {
  const res = libby.load(text);
  if (res.error) return setStatus(res.error, true);
  const sel = $("year");
  sel.innerHTML = "";
  for (const y of res.years) sel.add(new Option(y, y));
  setStatus("");
  $("result").hidden = false;
  showYear(res.years[0]);
}

$("year").addEventListener("change", () => showYear(Number($("year").value)));

// ---- render ----------------------------------------------------------------

async function showYear(year) {
  stats = libby.stats(year);
  if (stats.error) return setStatus(stats.error, true);
  renderSidebar(stats);
  await drawImage(stats);
}

function renderSidebar(s) {
  const tiles = [
    [s.books?.length ?? 0, "titles borrowed"],
    [s.totalBorrows, "total borrows"],
    [s.audiobooks, "audiobooks"],
    [s.ebooks, "ebooks"],
    [s.holds, "holds placed"],
    [s.topMonth || "—", "busiest month"],
  ];
  $("stats").replaceChildren(...tiles.map(([v, l]) => {
    const d = document.createElement("div");
    d.className = "stat";
    d.innerHTML = `<b></b><span></span>`;
    d.querySelector("b").textContent = v;
    d.querySelector("span").textContent = l;
    return d;
  }));

  $("books").replaceChildren(...(s.books || []).map((b) => {
    const li = document.createElement("li");
    const img = document.createElement("img");
    img.src = b.coverUrl; img.alt = ""; img.loading = "lazy";
    const div = document.createElement("div");
    const a = document.createElement("a");
    a.href = b.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = b.title;
    div.append(a);
    if (b.borrows > 1) {
      const badge = document.createElement("span");
      badge.className = "badge"; badge.textContent = `×${b.borrows}`;
      div.append(badge);
    }
    const small = document.createElement("small");
    small.textContent = `${b.author} · ${b.format}`;
    div.append(small);
    li.append(img, div);
    return li;
  }));
  if (!s.books?.length) $("books").innerHTML = "<li>No borrows this year.</li>";
}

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

// gridFor picks how many covers to show and how to lay them out.
function gridFor(n) {
  if (n >= 20) return { cols: 5, rows: 4 };
  if (n >= 12) return { cols: 4, rows: 3 };
  if (n >= 6) return { cols: 3, rows: 2 };
  return { cols: Math.max(n, 1), rows: 1 };
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

// mood mixes the top covers' colors into a dark, saturated background tone.
function mood(books) {
  const cols = books.slice(0, 8).map((b) => hexToRgb(b.color)).filter(Boolean);
  let [r, g, b] = cols.length
    ? cols.reduce((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2]], [0, 0, 0]).map((v) => v / cols.length)
    : [90, 30, 70];
  const max = Math.max(r, g, b, 1);
  const k = 120 / max; // normalize brightness so it's never muddy or blown out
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

let drawToken = 0;
async function drawImage(s) {
  const token = ++drawToken;
  const books = s.books || [];
  const { cols, rows } = gridFor(books.length);
  const shown = books.slice(0, cols * rows);
  await Promise.all([
    document.fonts.load("800 100px Fraunces"),
    document.fonts.load("600 40px Fraunces"),
    document.fonts.load("700 40px Inter"),
    document.fonts.load("400 40px Inter"),
  ]).catch(() => {});
  const imgs = await Promise.all(shown.map((b) => loadImage(b.coverUrl)));
  if (token !== drawToken) return; // a newer year was selected meanwhile

  const ctx = $("canvas").getContext("2d");
  const [r, g, b] = mood(books);
  const serif = "Fraunces, Georgia, serif", sans = "Inter, system-ui, sans-serif";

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

  const M = 60; // margin
  ctx.textBaseline = "alphabetic";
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
  ctx.font = `600 56px ${serif}`;
  ctx.fillText(books.length === 1 ? "book" : "books", M + numW + 24, 260);
  ctx.fillStyle = "rgba(255,255,255,.7)";
  ctx.font = `400 34px ${sans}`;
  const sub = [];
  if (s.audiobooks) sub.push(`${s.audiobooks} audiobook${s.audiobooks === 1 ? "" : "s"}`);
  if (s.ebooks) sub.push(`${s.ebooks} ebook${s.ebooks === 1 ? "" : "s"}`);
  ctx.fillText(fitText(ctx, sub.join(" · ") || "borrowed", W - M - (M + numW + 24), 34, 400, sans), M + numW + 24, 320);

  // cover grid
  const gap = 18, gridTop = 420, gridMaxH = 1000;
  let tw = (W - 2 * M - (cols - 1) * gap) / cols;
  let th = tw * 4 / 3;
  if (rows * th + (rows - 1) * gap > gridMaxH) {
    th = (gridMaxH - (rows - 1) * gap) / rows;
    tw = th * 3 / 4;
  }
  const gridW = cols * tw + (cols - 1) * gap;
  const gridH = rows * th + (rows - 1) * gap;
  const gx = (W - gridW) / 2;
  const gy = gridTop + (gridMaxH - gridH) / 2;
  shown.forEach((book, i) => {
    const x = gx + (i % cols) * (tw + gap);
    const y = gy + Math.floor(i / cols) * (th + gap);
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
      // cover-fit
      const sc = Math.max(tw / img.width, th / img.height);
      const iw = img.width * sc, ih = img.height * sc;
      ctx.drawImage(img, x + (tw - iw) / 2, y + (th - ih) / 2, iw, ih);
    } else {
      ctx.fillStyle = "#fff";
      ctx.font = `600 ${Math.round(tw / 8)}px ${serif}`;
      ctx.fillText(fitText(ctx, book.title, tw - 20, Math.round(tw / 8), 600, serif), x + 10, y + th / 2);
    }
    ctx.restore();
    if (book.borrows > 1) {
      const label = `×${book.borrows}`;
      ctx.font = `700 26px ${sans}`;
      const lw = ctx.measureText(label).width + 22;
      ctx.fillStyle = "rgba(0,0,0,.7)";
      roundRect(ctx, x + tw - lw - 10, y + 10, lw, 40, 20);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(label, x + tw - lw + 1, y + 39);
    }
  });
  if (books.length > shown.length) {
    ctx.fillStyle = "rgba(255,255,255,.7)";
    ctx.font = `400 30px ${sans}`;
    ctx.textAlign = "right";
    ctx.fillText(`+ ${books.length - shown.length} more`, gx + gridW, gy + gridH + 44);
    ctx.textAlign = "left";
  }

  // bottom stats
  const colY = 1520, colW = (W - 2 * M - 40) / 2;
  const label = (t, x, y) => {
    ctx.fillStyle = "rgba(255,255,255,.6)";
    ctx.font = `700 24px ${sans}`;
    ctx.letterSpacing = "5px";
    ctx.fillText(t, x, y);
    ctx.letterSpacing = "0px";
  };

  label("TOP AUTHORS", M, colY);
  (s.topAuthors || []).slice(0, 3).forEach((a, i) => {
    const y = colY + 62 + i * 56;
    ctx.fillStyle = "rgba(255,255,255,.45)";
    ctx.font = `600 36px ${serif}`;
    ctx.fillText(String(i + 1), M, y);
    ctx.fillStyle = "#fff";
    ctx.fillText(fitText(ctx, a.name, colW - 50, 38, 600, serif), M + 40, y);
  });

  const rx = M + colW + 40;
  label("BUSIEST MONTH", rx, colY);
  ctx.fillStyle = "#fff";
  ctx.font = `600 44px ${serif}`;
  ctx.fillText(s.topMonth || "—", rx, colY + 62);

  // month bars
  const max = Math.max(...s.months, 1);
  const barsY = colY + 210, barsH = 70, bw = (colW - 11 * 8) / 12;
  s.months.forEach((n, i) => {
    const h = Math.max(4, (n / max) * barsH);
    const x = rx + i * (bw + 8);
    ctx.fillStyle = n === max ? "#fff" : "rgba(255,255,255,.4)";
    roundRect(ctx, x, barsY - h, bw, h, 4);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.font = `400 18px ${sans}`;
    ctx.textAlign = "center";
    ctx.fillText(MONTHS[i][0], x + bw / 2, barsY + 26);
    ctx.textAlign = "left";
  });

  ctx.fillStyle = "rgba(255,255,255,.45)";
  ctx.font = `400 24px ${sans}`;
  const foot = [`${s.totalBorrows} borrows`, `${s.holds} holds`];
  if (s.libraries?.length) foot.push(s.libraries[0].name);
  ctx.fillText(fitText(ctx, foot.join(" · "), W - 2 * M, 24, 400, sans), M, H - 60);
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
