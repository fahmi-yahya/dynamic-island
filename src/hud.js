// hud.js — pengingat baterai lemah, HUD volume / kecerahan, dan slider di halaman musik
//
//  1. Baterai lemah : showLowBattery() / hideLowBattery() dipanggil main.js (ambang 10%).
//  2. HUD           : kalau volume atau kecerahan berubah dari luar (tombol Fn / keyboard laptop),
//                     island membuka sebentar jadi bar kecil berisi ikon + bar + angka.
//  3. Slider        : tombol volume di halaman musik membuka bar geser (volume ⇄ kecerahan),
//                     ikon speaker = bisukan, bar bisa digeser / di-scroll.
//
// Butuh command Rust: get_levels, set_volume, toggle_mute, set_brightness (lib.rs).
// Kecerahan hanya tersedia di layar internal laptop; kalau tidak ada, bagian kecerahan disembunyikan.
// main.js mendengar event "island-alert" dan "island-hud" supaya island melebar / jadi bar kecil.

const island = document.getElementById("island");
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const emit = (name, active) =>
  window.dispatchEvent(new CustomEvent(name, { detail: { active } }));
const call = (cmd, args) => window.__TAURI__?.core?.invoke?.(cmd, args);

/* =================== IKON =================== */
const svg = (inner) => `<svg viewBox="0 0 24 24">${inner}</svg>`;
const SPEAKER = '<path d="M11 5 6 9H2.5v6H6l5 4z"/>';
const ICON = {
  sun: svg(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  ),
  battery: svg(
    '<rect x="2" y="7" width="17" height="10" rx="2.5"/><path d="M22 11v2M6 10v4"/>',
  ),
};

function volumeIcon(level, muted) {
  if (muted || level === 0)
    return svg(`${SPEAKER}<path d="m16 9 5 6M21 9l-5 6"/>`);
  if (level < 50) return svg(`${SPEAKER}<path d="M15.5 9.5a4 4 0 0 1 0 5"/>`);
  return svg(
    `${SPEAKER}<path d="M15.5 9.5a4 4 0 0 1 0 5M18.5 6.5a8 8 0 0 1 0 11"/>`,
  );
}

/* =================== BATERAI LEMAH =================== */
const LOW_MS = 15000; // pengingat hilang sendiri setelah 15 detik
let lowEl = null;
let lowTimer = null;

function ensureLow() {
  if (lowEl || !island) return lowEl;
  lowEl = document.createElement("div");
  lowEl.className = "lb-alert";
  lowEl.setAttribute("role", "alert");
  lowEl.innerHTML =
    `<span class="lb-ic">${ICON.battery}</span>` +
    '<span class="lb-txt"><b class="lb-title"></b><span class="lb-sub">Colokkan charger sebelum mati</span></span>' +
    '<button class="lb-ok" type="button">Oke</button>';
  lowEl.addEventListener("click", (e) => {
    e.stopPropagation();
    hideLowBattery();
  });
  island.appendChild(lowEl);
  return lowEl;
}

export function showLowBattery(pct) {
  const el = ensureLow();
  if (!el) return;
  el.querySelector(".lb-title").textContent = `Baterai tinggal ${pct}%`;
  island.classList.add("lb-alerting");
  emit("island-alert", true);
  clearTimeout(lowTimer);
  lowTimer = setTimeout(hideLowBattery, LOW_MS);
}

export function hideLowBattery() {
  clearTimeout(lowTimer);
  lowTimer = null;
  if (!island?.classList.contains("lb-alerting")) return;
  island.classList.remove("lb-alerting");
  emit("island-alert", false);
}

/* =================== STATE VOLUME / KECERAHAN =================== */
const lv = { volume: null, muted: false, brightness: null };
let hasBrightness = false;
let primed = false; // polling pertama hanya mengambil nilai awal, tanpa HUD
const lastSet = { volume: -Infinity, brightness: -Infinity }; // waktu terakhir diatur dari island sendiri

const levelOf = (kind) =>
  kind === "volume" ? (lv.muted ? 0 : (lv.volume ?? 0)) : (lv.brightness ?? 0);

// kirim ke Rust berurutan; nilai terbaru menang (PowerShell butuh ~0,3 detik per perintah)
const pending = {};
const busy = {};

async function pushSet(kind) {
  if (busy[kind]) return;
  busy[kind] = true;
  try {
    while (pending[kind] !== undefined) {
      const v = pending[kind];
      pending[kind] = undefined;
      await (kind === "volume"
        ? call("set_volume", { level: v / 100 })
        : call("set_brightness", { level: v }));
    }
  } catch (_) {
  } finally {
    busy[kind] = false;
  }
}

function queueSet(kind, v) {
  pending[kind] = v;
  lastSet[kind] = performance.now();
  pushSet(kind);
}

/* =================== HUD (bar kecil saat berubah dari luar) =================== */
const HUD_MS = 2200;
let hudEl = null;
let hudKind = "volume";
let hudVisible = false;
let hudTimer = null;

function ensureHud() {
  if (hudEl || !island) return hudEl;
  hudEl = document.createElement("div");
  hudEl.className = "hud";
  hudEl.setAttribute("aria-hidden", "true");
  hudEl.innerHTML =
    '<span class="hud-ic"></span><div class="hud-bar"><i></i></div><b class="hud-val">0</b>';
  island.appendChild(hudEl);
  return hudEl;
}

function paintHud() {
  const el = ensureHud();
  if (!el) return;
  const v = Math.round(levelOf(hudKind));
  el.classList.toggle("kind-brightness", hudKind === "brightness");
  el.querySelector(".hud-ic").innerHTML =
    hudKind === "volume" ? volumeIcon(v, lv.muted) : ICON.sun;
  el.querySelector(".hud-bar i").style.width = `${v}%`;
  el.querySelector(".hud-val").textContent =
    lv.muted && hudKind === "volume" ? "—" : String(v);
}

function showHud(kind) {
  // island sedang dipakai (hover / lagu baru / pengingat) → bar di halaman musik sudah ikut berubah
  if (!hudVisible && island?.classList.contains("expanded")) return;
  hudKind = kind;
  paintHud();
  if (!hudVisible) {
    hudVisible = true;
    emit("island-hud", true);
  }
  clearTimeout(hudTimer);
  hudTimer = setTimeout(hideHud, HUD_MS);
}

function hideHud() {
  clearTimeout(hudTimer);
  hudTimer = null;
  if (!hudVisible) return;
  hudVisible = false;
  emit("island-hud", false);
}

/* =================== BAR GESER DI HALAMAN MUSIK =================== */
const pageMusic = document.getElementById("page-music");
const volBtn = pageMusic?.querySelector('.transport-row [title="Volume"]');
let rowEl = null;
let rowKind = "volume";

function buildRow() {
  if (rowEl || !pageMusic) return;
  rowEl = document.createElement("div");
  rowEl.className = "vol-row";
  rowEl.innerHTML =
    '<button class="vl-ic" type="button" title="Bisukan"></button>' +
    '<div class="vl-track"><i></i><span></span></div>' +
    '<b class="vl-val">0</b>' +
    '<button class="vl-mode" type="button" title="Ganti volume / kecerahan"></button>' +
    '<button class="vl-x" type="button" aria-label="Tutup">' +
    '<svg viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg></button>';
  pageMusic.after(rowEl); // saudara page-music: muncul hanya saat halaman musik aktif (lihat hud.css)

  const track = rowEl.querySelector(".vl-track");
  const apply = (ratio) => {
    if (rowKind === "volume") {
      lv.volume = Math.round(ratio * 100);
      lv.muted = false;
      queueSet("volume", lv.volume);
    } else {
      lv.brightness = clamp(Math.round(ratio * 100), 5, 100); // jangan sampai layar gelap total
      queueSet("brightness", lv.brightness);
    }
    refreshRow();
  };
  const ratioOf = (e) => {
    const r = track.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1);
  };

  let dragging = false;
  track.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    dragging = true;
    track.setPointerCapture(e.pointerId);
    apply(ratioOf(e));
  });
  track.addEventListener("pointermove", (e) => {
    if (dragging) apply(ratioOf(e));
  });
  const end = () => (dragging = false);
  track.addEventListener("pointerup", end);
  track.addEventListener("pointercancel", end);

  // scroll di atas bar = ±2 (juga mencegah gesek halaman ikut terpicu)
  rowEl.addEventListener(
    "wheel",
    (e) => {
      e.stopPropagation();
      e.preventDefault();
      const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!d) return;
      apply(clamp((levelOf(rowKind) + (d < 0 ? 2 : -2)) / 100, 0, 1));
    },
    { passive: false },
  );

  rowEl.querySelector(".vl-ic").addEventListener("click", async (e) => {
    e.stopPropagation();
    if (rowKind !== "volume") return;
    lv.muted = !lv.muted;
    lastSet.volume = performance.now();
    refreshRow();
    try {
      await call("toggle_mute");
    } catch (_) {}
  });

  rowEl.querySelector(".vl-mode").addEventListener("click", (e) => {
    e.stopPropagation();
    rowKind = rowKind === "volume" ? "brightness" : "volume";
    refreshRow();
  });

  rowEl.querySelector(".vl-x").addEventListener("click", (e) => {
    e.stopPropagation();
    closeRow();
  });
  rowEl.addEventListener("click", (e) => e.stopPropagation());
}

function refreshRow() {
  if (!rowEl || !island?.classList.contains("vol-open")) return;
  if (rowKind === "brightness" && !hasBrightness) rowKind = "volume";
  const v = Math.round(levelOf(rowKind));
  rowEl.dataset.kind = rowKind;
  rowEl.querySelector(".vl-ic").innerHTML =
    rowKind === "volume" ? volumeIcon(v, lv.muted) : ICON.sun;
  rowEl.querySelector(".vl-track i").style.width = `${v}%`;
  rowEl.querySelector(".vl-val").textContent =
    lv.muted && rowKind === "volume" ? "—" : String(v);
  const mode = rowEl.querySelector(".vl-mode");
  mode.innerHTML = rowKind === "volume" ? ICON.sun : volumeIcon(100, false);
  mode.style.display = hasBrightness ? "" : "none";
}

function openRow() {
  buildRow();
  rowKind = "volume";
  island?.classList.add("vol-open");
  hideHud();
  refreshRow();
  poll();
}

function closeRow() {
  // jangan sentuh class kalau memang tidak sedang terbuka: classList.remove() pada class yang
  // tidak ada tetap memicu MutationObserver, dan observer di bawah memanggil closeRow() lagi
  if (!island?.classList.contains("vol-open")) return;
  island.classList.remove("vol-open");
}

volBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  island?.classList.contains("vol-open") ? closeRow() : openRow();
});

// island menutup → bar geser ikut menutup
if (island) {
  new MutationObserver(() => {
    if (
      !island.classList.contains("expanded") &&
      island.classList.contains("vol-open")
    )
      closeRow();
  }).observe(island, { attributes: true, attributeFilter: ["class"] });
}

/* =================== POLLING =================== */
let polling = false;

async function poll() {
  if (polling || !window.__TAURI__?.core?.invoke) return;
  polling = true;
  try {
    const r = await call("get_levels");
    const now = performance.now();
    const vol = Math.round(r.volume * 100);
    const muted = Boolean(r.muted);
    const br = r.brightness ?? null;
    hasBrightness = br !== null;

    const volFresh = now - lastSet.volume > 1200; // bukan hasil geseran kita sendiri
    const brFresh = now - lastSet.brightness > 2500; // WMI telat membaca → beri jeda lebih lama

    if (primed) {
      if ((vol !== lv.volume || muted !== lv.muted) && volFresh)
        showHud("volume");
      else if (
        br !== null &&
        lv.brightness !== null &&
        br !== lv.brightness &&
        brFresh
      )
        showHud("brightness");
    }

    if (volFresh) {
      lv.volume = vol;
      lv.muted = muted;
    }
    if (br !== null && (brFresh || lv.brightness === null)) lv.brightness = br;
    primed = true;

    if (hudVisible) paintHud();
    refreshRow();
  } catch (_) {
  } finally {
    polling = false;
  }
}

// Panggilan berikutnya dijadwalkan setelah yang sekarang selesai (tidak menumpuk kalau Rust lambat).
// Cepat (250 ms) hanya saat HUD / bar geser terbuka, selebihnya 400 ms.
if (/\bWindows\b/.test(navigator.userAgent)) {
  (function pollLoop() {
    poll().finally(() => {
      setTimeout(
        pollLoop,
        hudVisible || island?.classList.contains("vol-open") ? 250 : 400,
      );
    });
  })();
} else if (volBtn) {
  volBtn.disabled = true;
}
