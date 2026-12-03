// shelf.js — halaman Shelf (halaman 6): simpan foto, file, dan teks sementara di island
//
//  - Seret file / foto / teks dari aplikasi lain ke island: island membuka sendiri ke halaman
//    Shelf (main.js mendengar event "shelf-drag"). Lepas = tersimpan.
//  - Ctrl+V di halaman Shelf menempel gambar, file, atau teks dari clipboard.
//  - Tile "Add": tab File membuka pemilih file, tab Teks membuka editor kecil.
//  - Klik item: teks / gambar disalin ke clipboard, file lain disimpan (diunduh).
//    Item juga bisa diseret keluar dari island ke aplikasi lain.
//  - Isi disimpan di IndexedDB ("di-shelf"), jadi tetap ada setelah aplikasi ditutup.
//
// Butuh "dragDropEnabled": false pada jendela di tauri.conf.json. Kalau true, Tauri mencegat file
// yang dijatuhkan dan event drag & drop HTML5 tidak pernah sampai ke halaman ini.

/* =================== KONFIGURASI =================== */
const DB_NAME = "di-shelf";
const STORE = "items";
const MAX_FILE = 50 * 1024 * 1024; // batas per file (byte)
const MAX_ITEMS = 60; // batas jumlah item di Shelf
const MAX_TEXT = 5000; // batas panjang satu teks (karakter)
const THUMB = 128; // sisi thumbnail gambar (px)

const island = document.getElementById("island");
const pageEl = document.getElementById("page-shelf");

const emit = (name, detail) =>
  window.dispatchEvent(new CustomEvent(name, { detail }));

/* =================== IKON =================== */
const svg = (inner) => `<svg viewBox="0 0 24 24">${inner}</svg>`;
const ICON = {
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  x: svg('<path d="m6 6 12 12M18 6 6 18"/>'),
  down: svg('<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>'),
  tray: svg(
    '<path d="M12 3v10M8 9l4 4 4-4"/><path d="M3 14v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/>',
  ),
  note: svg(
    '<rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9.5 3h5v4h-5zM9.5 12h5M9.5 16h3"/>',
  ),
  doc: svg(
    '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  ),
  audio: svg(
    '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  ),
  video: svg(
    '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m10 9.5 5 2.5-5 2.5z"/>',
  ),
  zip: svg('<path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/>'),
  code: svg('<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>'),
  sheet: svg(
    '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
  ),
  slide: svg(
    '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v4M8 21h8"/>',
  ),
};

// jenis file → warna + ikon (berdasarkan ekstensi)
const KINDS = [
  { ext: "pdf", c: "#e5484d", i: "doc" },
  { ext: "doc docx odt rtf txt md", c: "#3e63dd", i: "doc" },
  { ext: "xls xlsx csv tsv ods", c: "#30a46c", i: "sheet" },
  { ext: "ppt pptx key odp", c: "#f76b15", i: "slide" },
  { ext: "zip rar 7z tar gz tgz", c: "#d9990b", i: "zip" },
  { ext: "mp3 wav flac m4a ogg aac opus", c: "#8e4ec6", i: "audio" },
  { ext: "mp4 mkv mov avi webm m4v", c: "#d6409f", i: "video" },
  {
    ext: "js ts jsx tsx py rs go c h cpp cs java kt php rb sh ps1 html css json xml toml yml yaml sql",
    c: "#12a594",
    i: "code",
  },
];

const MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

/* =================== UTIL =================== */
const pad = (n) => String(n).padStart(2, "0");
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

const newId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  const mb = n / 1048576;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

const isUrl = (s) => /^https?:\/\/\S+$/i.test(s.trim());

function kindOf(ext) {
  return (
    KINDS.find((k) => k.ext.split(" ").includes(ext)) || {
      c: "#6f6f7b",
      i: "doc",
    }
  );
}

/* =================== PENYIMPANAN (IndexedDB) =================== */
let memoryOnly = false; // IndexedDB tidak tersedia → item hanya hidup selama aplikasi jalan
let dbPromise = null;

function openDb() {
  dbPromise ||= new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error("no indexedDB"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () =>
      req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(mode, fn) {
  const d = await openDb();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    let req;
    try {
      req = fn(t.objectStore(STORE));
    } catch (e) {
      reject(e);
      return;
    }
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** Simpan satu item. false = penyimpanan penuh (item tidak boleh ditambahkan). */
async function dbPut(item) {
  if (memoryOnly) return true;
  try {
    await tx("readwrite", (st) => st.put(item));
    return true;
  } catch (e) {
    if (e?.name === "QuotaExceededError") return false;
    memoryOnly = true;
    return true;
  }
}

async function dbDelete(ids) {
  if (memoryOnly || !ids.length) return;
  try {
    await tx("readwrite", (st) => {
      ids.forEach((id) => st.delete(id));
    });
  } catch (_) {}
}

async function dbAll() {
  try {
    return (await tx("readonly", (st) => st.getAll())) || [];
  } catch (_) {
    memoryOnly = true;
    return [];
  }
}

/* =================== STATE =================== */
let items = []; // terbaru di depan
let tab = "files"; // files | text
let active = false;
let composing = false;
const fresh = new Set(); // id yang baru masuk (untuk animasi)

const tabOf = (it) => (it.kind === "text" ? "text" : "files");
const byId = (id) => items.find((it) => it.id === id);
const sortItems = () => items.sort((a, b) => b.at - a.at);

// URL objek untuk thumbnail / file, dibuat sekali per item lalu dibuang saat item dihapus
const urls = new Map();

function urlFor(it, which) {
  const key = `${it.id}:${which}`;
  let u = urls.get(key);
  if (!u) {
    const blob = which === "t" ? it.thumb : it.blob;
    if (!blob) return "";
    u = URL.createObjectURL(blob);
    urls.set(key, u);
  }
  return u;
}

function dropUrls(id) {
  for (const w of ["t", "b"]) {
    const key = `${id}:${w}`;
    const u = urls.get(key);
    if (u) URL.revokeObjectURL(u);
    urls.delete(key);
  }
}

/* =================== ELEMEN =================== */
const $ = (id) => document.getElementById(id);
const stripEl = $("sf-strip");
const countEl = $("sf-count");
const hintEl = $("sf-hint");
const prevBtn = $("sf-prev");
const nextBtn = $("sf-next");
const inputEl = $("sf-input");
const fileEl = $("sf-file");
const clearBtn = $("sf-clear");
const cancelBtn = $("sf-cancel");
const saveBtn = $("sf-save");
const tabBtns = Array.from(document.querySelectorAll(".sf-tab"));

/* =================== PESAN KECIL (di footer) =================== */
let flashTimer = null;

function baseHint() {
  if (composing) return "Ctrl+Enter untuk menyimpan";
  const empty = !items.some((it) => tabOf(it) === tab);
  if (tab === "files")
    return empty
      ? "Foto dari clipboard juga bisa ditempel dengan Ctrl+V"
      : "Seret file atau foto ke sini, atau tempel dengan Ctrl+V";
  return empty
    ? "Teks dari aplikasi lain juga bisa diseret ke sini"
    : "Ketik atau seret teks ke sini, atau tempel dengan Ctrl+V";
}

function setHint(text, cls = "") {
  if (!hintEl) return;
  hintEl.textContent = text;
  hintEl.className = `sf-hint ${cls}`.trim();
}

function resetHint() {
  clearTimeout(flashTimer);
  flashTimer = null;
  setHint(baseHint());
}

function flash(text, cls = "flash") {
  setHint(text, cls);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(resetHint, cls === "warn" ? 3600 : 2000);
}

/* =================== TAMPILAN =================== */
function tileHtml(it) {
  const isNew = fresh.has(it.id) ? " new" : "";
  const id = esc(it.id);

  if (it.kind === "text") {
    const link = isUrl(it.text);
    const preview = it.text.length > 180 ? it.text.slice(0, 180) : it.text;
    return (
      `<div class="sf-tile text${isNew}" role="button" tabindex="0" draggable="true" data-id="${id}" title="Klik untuk menyalin">` +
      `<div class="sf-thumb"><div class="sf-note${link ? " link" : ""}">${esc(preview)}</div>` +
      `<button class="sf-x" type="button" data-act="remove" aria-label="Hapus">${ICON.x}</button></div>` +
      `<div class="sf-name">${link ? "Link" : "Text"}</div>` +
      `<div class="sf-sub">${it.text.length} chars</div></div>`
    );
  }

  const ext = extOf(it.name);
  let face;
  if (it.thumb) {
    face = `<img src="${urlFor(it, "t")}" alt="" draggable="false" />`;
  } else {
    const k = kindOf(ext);
    face = `<div class="sf-file" style="--c:${k.c}">${ICON[k.i]}<span>${esc((ext || "file").slice(0, 4).toUpperCase())}</span></div>`;
  }
  const tip = it.thumb ? "Klik untuk menyalin gambar" : "Klik untuk menyimpan";
  return (
    `<div class="sf-tile${isNew}" role="button" tabindex="0" draggable="true" data-id="${id}" title="${esc(it.name)}. ${tip}">` +
    `<div class="sf-thumb">${face}` +
    `<button class="sf-dl" type="button" data-act="save" aria-label="Simpan">${ICON.down}</button>` +
    `<button class="sf-x" type="button" data-act="remove" aria-label="Hapus">${ICON.x}</button></div>` +
    `<div class="sf-name">${esc(it.name)}</div>` +
    `<div class="sf-sub">${fmtSize(it.size)}</div></div>`
  );
}

function render() {
  if (!stripEl) return;
  const list = items.filter((it) => tabOf(it) === tab);
  const n = list.length;

  if (countEl)
    countEl.textContent =
      n === 0 ? "Empty" : `${n} ${n === 1 ? "item" : "items"}`;

  const keep = stripEl.scrollLeft;
  if (!n) {
    stripEl.innerHTML =
      tab === "files"
        ? `<button class="sf-empty" type="button" data-act="add">${ICON.tray}<b>Seret file atau foto ke sini</b><span>atau klik untuk memilih dari komputer</span></button>`
        : `<button class="sf-empty" type="button" data-act="add">${ICON.note}<b>Belum ada teks</b><span>Klik untuk mengetik, atau tempel dengan Ctrl+V</span></button>`;
  } else {
    stripEl.innerHTML =
      `<div class="sf-tile sf-add" role="button" tabindex="0" data-act="add" title="${tab === "files" ? "Pilih file" : "Tulis teks"}">` +
      `<div class="sf-thumb">${ICON.plus}</div><div class="sf-name">Add</div></div>` +
      list.map(tileHtml).join("");
  }
  stripEl.scrollLeft = keep;

  tabBtns.forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });

  if (clearBtn) clearBtn.hidden = composing || n === 0;
  if (cancelBtn) cancelBtn.hidden = !composing;
  if (saveBtn) saveBtn.hidden = !composing;
  if (!flashTimer) setHint(baseHint());
  requestAnimationFrame(syncScroll);
}

function syncScroll() {
  if (!stripEl) return;
  const max = stripEl.scrollWidth - stripEl.clientWidth;
  const left = stripEl.scrollLeft > 2;
  const right = max > 2 && stripEl.scrollLeft < max - 2;
  stripEl.classList.toggle("can-left", left);
  stripEl.classList.toggle("can-right", right);
  prevBtn?.classList.toggle("show", left);
  nextBtn?.classList.toggle("show", right);
}

function setTab(next) {
  if (tab === next) return;
  tab = next;
  if (stripEl) stripEl.scrollLeft = 0;
  disarmClear();
  resetHint();
  render();
}

/* =================== GAMBAR: THUMBNAIL & SALIN =================== */
function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  return img
    .decode()
    .then(() => ({ img, done: () => URL.revokeObjectURL(url) }))
    .catch((e) => {
      URL.revokeObjectURL(url);
      throw e;
    });
}

const toBlob = (canvas, type, q) =>
  new Promise((res) => canvas.toBlob(res, type, q));

/** Potong tengah jadi persegi THUMB×THUMB. null = bukan gambar yang bisa dibaca. */
async function makeThumb(file, type) {
  if (type === "image/svg+xml") return file; // vektor: pakai aslinya (kecil)
  const { img, done } = await loadImage(file);
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return null;
    const side = Math.min(w, h);
    const out = Math.min(THUMB, side);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = out;
    canvas
      .getContext("2d")
      .drawImage(
        img,
        (w - side) / 2,
        (h - side) / 2,
        side,
        side,
        0,
        0,
        out,
        out,
      );
    return (
      (await toBlob(canvas, "image/webp", 0.85)) ||
      (await toBlob(canvas, "image/png"))
    );
  } finally {
    done();
  }
}

async function toPng(blob) {
  const { img, done } = await loadImage(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    const png = await toBlob(canvas, "image/png");
    if (!png) throw new Error("png");
    return png;
  } finally {
    done();
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    // cadangan: textarea sementara
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (_) {}
    ta.remove();
    return ok;
  }
}

async function copyImage(it) {
  try {
    const png = it.blob.type === "image/png" ? it.blob : await toPng(it.blob);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return true;
  } catch (_) {
    return false;
  }
}

function saveFile(it) {
  const a = document.createElement("a");
  a.href = urlFor(it, "b");
  a.download = it.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  flash(`Menyimpan ${it.name}…`);
}

async function activate(it) {
  if (it.kind === "text") {
    flash(
      (await copyText(it.text)) ? "Teks disalin" : "Gagal menyalin teks",
      "flash",
    );
  } else if (it.thumb) {
    if (await copyImage(it)) flash("Gambar disalin");
    else flash("Gambar tidak bisa disalin, pakai tombol simpan", "warn");
  } else {
    saveFile(it);
  }
}

/* =================== TAMBAH / HAPUS =================== */
let queue = Promise.resolve(); // satu per satu supaya urutan dan jumlah item tetap benar

function nameFor(f) {
  // gambar dari clipboard selalu bernama "image.png" → beri nama yang lebih berguna
  if (/^image\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name)) {
    const d = new Date();
    return `Image ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}.${extOf(f.name)}`;
  }
  return f.name || "File";
}

async function addFiles(files, dirs = 0) {
  let saved = 0;
  let tooBig = 0;
  let noSpace = false;
  let full = false;
  const base = Date.now();

  for (const f of files) {
    if (items.length >= MAX_ITEMS) {
      full = true;
      break;
    }
    if (f.size > MAX_FILE) {
      tooBig++;
      continue;
    }
    const type = f.type || MIME[extOf(f.name)] || "application/octet-stream";
    const it = {
      id: newId(),
      kind: "file",
      name: nameFor(f),
      type,
      size: f.size,
      at: base - saved,
      blob: f,
      thumb: null,
    };
    if (type.startsWith("image/"))
      it.thumb = await makeThumb(f, type).catch(() => null);
    if (!(await dbPut(it))) {
      noSpace = true;
      break;
    }
    items.push(it);
    fresh.add(it.id);
    saved++;
  }

  sortItems();
  if (saved) tab = "files";
  render();
  setTimeout(() => {
    fresh.clear();
  }, 700);

  const problems = [];
  if (tooBig)
    problems.push(
      `${tooBig} file lebih dari ${Math.round(MAX_FILE / 1048576)} MB`,
    );
  if (dirs)
    problems.push(
      "folder belum bisa disimpan, masukkan file-nya satu per satu",
    );
  if (full) problems.push(`Shelf penuh (maks ${MAX_ITEMS} item)`);
  if (noSpace) problems.push("penyimpanan penuh");

  if (problems.length) {
    const lead = saved ? `Tersimpan ${saved} file. ` : "Tidak disimpan: ";
    flash(lead + problems.join(", "), "warn");
  } else if (saved) {
    flash(
      memoryOnly
        ? `Tersimpan ${saved} file (hilang saat aplikasi ditutup)`
        : `Tersimpan ${saved} file`,
    );
  }
}

async function addText(raw) {
  const text = String(raw).replace(/\r\n/g, "\n").trim().slice(0, MAX_TEXT);
  if (!text) return false;
  if (items.some((it) => it.kind === "text" && it.text === text)) {
    tab = "text";
    render();
    flash("Teks itu sudah ada di Shelf");
    return false;
  }
  if (items.length >= MAX_ITEMS) {
    flash(`Shelf penuh (maks ${MAX_ITEMS} item)`, "warn");
    return false;
  }
  const it = {
    id: newId(),
    kind: "text",
    name: isUrl(text) ? "Link" : "Text",
    type: "text/plain",
    size: text.length,
    at: Date.now(),
    text,
  };
  if (!(await dbPut(it))) {
    flash("Penyimpanan penuh", "warn");
    return false;
  }
  items.push(it);
  fresh.add(it.id);
  sortItems();
  tab = "text";
  render();
  setTimeout(() => fresh.clear(), 700);
  flash("Teks tersimpan");
  return true;
}

/** Isi dari drop / paste → Shelf. File lebih diutamakan daripada teks. */
function ingest({ files = [], text = "", dirs = 0 }) {
  queue = queue
    .then(async () => {
      if (files.length) await addFiles(files, dirs);
      else if (text.trim()) await addText(text);
      else if (dirs)
        flash(
          "Folder belum bisa disimpan, masukkan file-nya satu per satu",
          "warn",
        );
    })
    .catch(() => flash("Gagal menyimpan", "warn"));
}

async function removeItem(id) {
  const it = byId(id);
  if (!it) return;
  dropUrls(id);
  items = items.filter((x) => x.id !== id);
  render();
  await dbDelete([id]);
}

// "Clear all" butuh dua kali tekan supaya tidak terhapus tanpa sengaja
let clearArmed = false;
let clearTimer = null;

function disarmClear() {
  clearTimeout(clearTimer);
  clearArmed = false;
  if (clearBtn) clearBtn.textContent = "Clear all";
}

async function clearTab() {
  const gone = items.filter((it) => tabOf(it) === tab);
  gone.forEach((it) => dropUrls(it.id));
  items = items.filter((it) => tabOf(it) !== tab);
  render();
  await dbDelete(gone.map((it) => it.id));
}

/* =================== KLIK, KEYBOARD, DRAG KELUAR =================== */
let internalDrag = false; // sedang menyeret item dari Shelf sendiri → jangan dianggap drop masuk

if (stripEl) {
  stripEl.addEventListener("click", (e) => {
    e.stopPropagation();
    const actEl = e.target.closest("[data-act]");
    const act = actEl?.dataset.act;
    if (act === "add") return openAdd();
    const tile = e.target.closest(".sf-tile[data-id]");
    const it = tile && byId(tile.dataset.id);
    if (!it) return;
    if (act === "remove") return removeItem(it.id);
    if (act === "save") return saveFile(it);
    activate(it);
  });

  stripEl.addEventListener("keydown", (e) => {
    if (e.target.tagName === "BUTTON") return; // tombol asli sudah menangani Enter / Spasi sendiri
    const tile = e.target.closest?.(".sf-tile");
    if (!tile) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      tile.click();
    } else if (
      (e.key === "Delete" || e.key === "Backspace") &&
      tile.dataset.id
    ) {
      e.preventDefault();
      removeItem(tile.dataset.id);
    }
  });

  // geser: roda vertikal → horizontal (geseran horizontal tetap dipakai main.js untuk pindah halaman)
  stripEl.addEventListener(
    "wheel",
    (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      stripEl.scrollLeft += e.deltaY;
    },
    { passive: false },
  );

  stripEl.addEventListener("scroll", syncScroll, { passive: true });

  // seret item keluar island → aplikasi lain
  stripEl.addEventListener("dragstart", (e) => {
    const tile = e.target.closest?.(".sf-tile[data-id]");
    const it = tile && byId(tile.dataset.id);
    if (!it || !e.dataTransfer) return;
    internalDrag = true;
    e.dataTransfer.effectAllowed = "copy";
    if (it.kind === "text") {
      e.dataTransfer.setData("text/plain", it.text);
    } else {
      const name = it.name.replace(/[:/\\]/g, "_");
      e.dataTransfer.setData(
        "DownloadURL",
        `${it.type}:${name}:${urlFor(it, "b")}`,
      );
    }
  });
  stripEl.addEventListener("dragend", () => {
    internalDrag = false;
  });

  new ResizeObserver(syncScroll).observe(stripEl);
}

prevBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  stripEl.scrollBy({ left: -stripEl.clientWidth * 0.8, behavior: "smooth" });
});

nextBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  stripEl.scrollBy({ left: stripEl.clientWidth * 0.8, behavior: "smooth" });
});

tabBtns.forEach((b) =>
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    if (composing) closeEditor();
    setTab(b.dataset.tab);
  }),
);

clearBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (!clearArmed) {
    clearArmed = true;
    clearBtn.textContent = "Yakin?";
    clearTimer = setTimeout(disarmClear, 2500);
    return;
  }
  disarmClear();
  clearTab();
});

/* =================== PEMILIH FILE & EDITOR TEKS =================== */
// Selama dialog / editor terbuka kursor meninggalkan island, jadi island harus ditahan terbuka
// (main.js mendengar "island-hold").
let held = false;

function hold(on) {
  if (held === on) return;
  held = on;
  emit("island-hold", { active: on });
}

let pickerTimer = null;

function openPicker() {
  if (!fileEl) return;
  hold(true);
  clearTimeout(pickerTimer);
  pickerTimer = setTimeout(() => hold(false), 120000); // jaga-jaga kalau tidak ada event penutup
  fileEl.click();
}

function pickerDone() {
  clearTimeout(pickerTimer);
  setTimeout(() => {
    if (!composing) hold(false);
  }, 400);
}

fileEl?.addEventListener("change", () => {
  const files = Array.from(fileEl.files || []);
  fileEl.value = "";
  if (files.length) ingest({ files });
  pickerDone();
});
fileEl?.addEventListener("cancel", pickerDone);

function openAdd() {
  if (tab === "files") openPicker();
  else openEditor();
}

function openEditor() {
  if (!inputEl || composing) return;
  composing = true;
  pageEl.classList.add("composing");
  inputEl.value = "";
  hold(true);
  resetHint();
  render();
  inputEl.focus();
}

function closeEditor() {
  if (!composing) return;
  composing = false;
  pageEl.classList.remove("composing");
  hold(false);
  resetHint();
  render();
}

async function saveEditor() {
  const text = inputEl.value;
  closeEditor();
  await addText(text);
}

inputEl?.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Escape") {
    e.preventDefault();
    closeEditor();
  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    saveEditor();
  }
});

// kolom kosong kehilangan fokus → editor menutup sendiri (tidak menahan island terbuka terus)
inputEl?.addEventListener("blur", () => {
  setTimeout(() => {
    if (
      composing &&
      !inputEl.value.trim() &&
      document.activeElement !== inputEl
    )
      closeEditor();
  }, 150);
});

cancelBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  closeEditor();
});

saveBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  saveEditor();
});

pageEl?.addEventListener("click", (e) => e.stopPropagation());

/* =================== TEMPEL (Ctrl+V) =================== */
document.addEventListener("paste", (e) => {
  if (!active || composing) return;
  const t = e.target;
  if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT")) return;
  const cd = e.clipboardData;
  if (!cd) return;

  const files = Array.from(cd.files || []);
  const text = cd.getData("text/plain") || "";
  if (!files.length && !text.trim()) return;
  e.preventDefault();

  // salinan dari spreadsheet / dokumen membawa gambar + teks: teks yang dimaksud.
  // File sungguhan (Explorer) atau gambar tanpa teks: simpan sebagai file.
  const onlyImages =
    files.length > 0 && files.every((f) => f.type.startsWith("image/"));
  if (files.length && !(onlyImages && text.trim())) ingest({ files });
  else ingest({ text });
});

/* =================== SERET & LEPAS KE ISLAND =================== */
let dragOn = false;
let dragTimer = null;

const hasPayload = (dt) =>
  Boolean(dt?.types) &&
  ["Files", "text/plain", "text/uri-list", "text/html"].some((t) =>
    Array.from(dt.types).includes(t),
  );

function beginDrag() {
  if (dragOn) return;
  dragOn = true;
  island.classList.add("shelf-dragging");
  emit("shelf-drag", { active: true });
}

function endDrag(dropped) {
  clearTimeout(dragTimer);
  dragTimer = null;
  if (!dragOn) return;
  dragOn = false;
  island.classList.remove("shelf-dragging");
  emit("shelf-drag", { active: false, dropped });
}

// event "dragover" berhenti datang kalau kursor meninggalkan island → anggap batal
const armDragTimer = () => {
  clearTimeout(dragTimer);
  dragTimer = setTimeout(() => endDrag(false), 700);
};

/** Baca isi drop saat itu juga (DataTransfer tidak bisa dibaca setelah event selesai). */
function readDrop(dt) {
  const files = [];
  let dirs = 0;
  const list = Array.from(dt.items || []);
  if (list.length) {
    for (const item of list) {
      if (item.kind !== "file") continue;
      const entry = item.webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        dirs++;
        continue;
      }
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  } else {
    files.push(...Array.from(dt.files || []));
  }
  const text = dt.getData("text/plain") || dt.getData("text/uri-list") || "";
  return { files, text, dirs };
}

if (island) {
  island.addEventListener("dragenter", (e) => {
    if (internalDrag || !hasPayload(e.dataTransfer)) return;
    e.preventDefault();
    beginDrag();
    armDragTimer();
  });

  island.addEventListener("dragover", (e) => {
    if (internalDrag || !hasPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    beginDrag();
    armDragTimer();
  });

  island.addEventListener("dragleave", (e) => {
    if (!dragOn) return;
    if (!e.relatedTarget || !island.contains(e.relatedTarget)) armDragTimer();
  });

  island.addEventListener("drop", (e) => {
    if (internalDrag || !hasPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const payload = readDrop(e.dataTransfer);
    endDrag(true);
    ingest(payload);
  });
}

// Di luar island: jangan biarkan webview membuka file yang dijatuhkan (itu mengganti isi island)
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  if (island && !island.contains(e.target) && e.dataTransfer)
    e.dataTransfer.dropEffect = "none";
});
window.addEventListener("drop", (e) => e.preventDefault());

/* =================== API UNTUK main.js =================== */
/** Dipanggil main.js saat halaman berganti. */
export function setShelfActive(on) {
  active = on;
  if (!on) {
    closeEditor();
    disarmClear();
  } else {
    render();
  }
}

/* =================== MULAI =================== */
if (pageEl) {
  render();
  dbAll().then((rows) => {
    // kalau ada yang ditambahkan selagi memuat, jangan ditimpa
    const have = new Set(items.map((it) => it.id));
    rows.forEach((r) => {
      if (!have.has(r.id)) items.push(r);
    });
    sortItems();
    render();
  });
}
