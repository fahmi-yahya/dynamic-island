// todo.js — halaman To-do (halaman 7)
//
//  - Ketik di kolom lalu Enter (atau tombol +) untuk menambah tugas.
//  - Klik lingkaran = selesai / batal selesai, klik × = hapus, "Hapus selesai" = buang semua yang selesai.
//  - Tugas yang belum selesai tampil di atas (terbaru dulu), yang selesai di bawah.
//  - Disimpan di localStorage ("di.todos"), jadi tetap ada setelah aplikasi ditutup.
//  - Selama kolom ketik dipakai, island ditahan terbuka lewat event "island-hold" (didengar main.js).

const KEY = "di.todos";
const MAX_ITEMS = 100;
const MAX_LEN = 120;

const island = document.getElementById("island");
const pageEl = document.getElementById("page-todo");
const formEl = document.getElementById("td-form");
const inputEl = document.getElementById("td-input");
const listEl = document.getElementById("td-list");
const countEl = document.getElementById("td-count");
const clearBtn = document.getElementById("td-clear");

const emit = (name, detail) =>
  window.dispatchEvent(new CustomEvent(name, { detail }));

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

/* =================== PENYIMPANAN =================== */
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x) => x && typeof x.t === "string" && x.t.trim())
      .map((x) => ({
        id: String(x.id || newId()),
        t: x.t.slice(0, MAX_LEN),
        done: Boolean(x.done),
      }));
  } catch (_) {
    return [];
  }
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch (_) {}
}

let items = load(); // terbaru di depan
let freshId = null; // tugas yang baru ditambahkan (untuk animasi masuk)

/* =================== TAMPILAN =================== */
const CHECK = '<svg viewBox="0 0 24 24"><path d="m6 12.5 4 4 8-9" /></svg>';
const CROSS =
  '<svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17" /></svg>';

function render() {
  if (!listEl) return;
  const open = items.filter((x) => !x.done);
  const done = items.filter((x) => x.done);
  const ordered = [...open, ...done];

  if (countEl) countEl.textContent = `${done.length}/${items.length}`;
  if (clearBtn) clearBtn.hidden = done.length === 0;

  if (!ordered.length) {
    listEl.innerHTML =
      '<div class="td-empty"><b>Belum ada tugas</b><span>Ketik di atas lalu tekan Enter</span></div>';
    return;
  }

  listEl.innerHTML = ordered
    .map(
      (x) =>
        `<div class="td-item${x.done ? " done" : ""}${x.id === freshId ? " new" : ""}" data-id="${esc(x.id)}">` +
        `<button class="td-check" type="button" data-act="toggle" role="checkbox" aria-checked="${x.done}" aria-label="Tandai selesai">${CHECK}</button>` +
        `<span class="td-text" title="${esc(x.t)}">${esc(x.t)}</span>` +
        `<button class="td-x" type="button" data-act="remove" aria-label="Hapus">${CROSS}</button></div>`,
    )
    .join("");
  freshId = null;
}

/* =================== AKSI =================== */
function add(text) {
  const t = String(text).replace(/\s+/g, " ").trim().slice(0, MAX_LEN);
  if (!t || items.length >= MAX_ITEMS) return false;
  const it = { id: newId(), t, done: false };
  items.unshift(it);
  freshId = it.id;
  save();
  render();
  listEl.scrollTop = 0;
  return true;
}

formEl?.addEventListener("submit", (e) => {
  e.preventDefault();
  if (add(inputEl.value)) inputEl.value = "";
});

listEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  const btn = e.target.closest("[data-act]");
  const row = e.target.closest(".td-item");
  const it = row && items.find((x) => x.id === row.dataset.id);
  if (!btn || !it) return;
  if (btn.dataset.act === "toggle") it.done = !it.done;
  else items = items.filter((x) => x !== it);
  save();
  render();
});

clearBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  items = items.filter((x) => !x.done);
  save();
  render();
});

pageEl?.addEventListener("click", (e) => e.stopPropagation());

/* =================== FOKUS KOLOM KETIK =================== */
// Saat mengetik kursor sering keluar dari island; tahan island terbuka selama kolom aktif.
let held = false;
function hold(on) {
  if (held === on) return;
  held = on;
  emit("island-hold", { active: on });
}

inputEl?.addEventListener("focus", () => hold(true));
inputEl?.addEventListener("blur", () => hold(false));
inputEl?.addEventListener("keydown", (e) => {
  e.stopPropagation(); // jangan sampai pintasan lain ikut terpicu
  if (e.key === "Escape") {
    e.preventDefault();
    inputEl.blur();
  }
});

/** Dipanggil main.js saat halaman berganti. */
export function setTodoActive(on) {
  if (!on) inputEl?.blur();
  else render();
}

// island menutup → lepas fokus kolom (supaya tidak menahan island terbuka terus)
if (island) {
  new MutationObserver(() => {
    if (!island.classList.contains("expanded")) inputEl?.blur();
  }).observe(island, { attributes: true, attributeFilter: ["class"] });
}

render();
