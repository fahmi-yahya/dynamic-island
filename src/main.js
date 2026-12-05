import { setWidgetsActive, setBattery } from "./widgets.js";
import { setPrayerActive } from "./prayer.js";
import { setTodoActive } from "./todo.js"; // To-do: daftar tugas sederhana
import { setShelfActive } from "./shelf.js"; // Shelf: simpan file / foto / teks (seret ke island)
import { showLowBattery, hideLowBattery } from "./hud.js"; // baterai lemah, HUD volume/kecerahan
import "./pomodoro.js"; // halaman Pomodoro mengurus dirinya sendiri

const island = document.getElementById("island");

const STATUS_HTML = `<span class="ring"><svg class="bat-ring-svg" viewBox="0 0 22 22"><circle class="bat-ring-track" cx="11" cy="11" r="8.5"/><circle class="bat-ring-fill" cx="11" cy="11" r="8.5"/></svg><svg class="bolt" viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></span><span class="js-date"></span><b class="js-clock"></b><span class="wave"><span></span><span></span><span></span><span></span><span></span></span>`;
document.querySelectorAll("[data-status]").forEach((el) => {
  el.innerHTML = STATUS_HTML;
});

const batRingEls = Array.from(document.querySelectorAll(".bat-ring-fill"));
const compactClockEl = document.getElementById("compact-clock");
const expandedDateEls = Array.from(document.querySelectorAll(".js-date"));
const expandedClockEls = Array.from(document.querySelectorAll(".js-clock"));
const calBatDetailEl = document.getElementById("cal-bat-detail");
const batPctEls = Array.from(document.querySelectorAll(".js-batpct"));

const coverBoxEl = document.querySelector(".cover-box");
const coverImgEl = document.getElementById("cover-img");
const trackTitleEl = document.getElementById("track-title");
const trackArtistEl = document.getElementById("track-artist");
const trackAlbumEl = document.getElementById("track-album");
const compactCoverEl = document.querySelector(".compact-cover");
const compactCoverImgEl = document.getElementById("compact-cover-img");
const timeElapsedEl = document.getElementById("time-elapsed");
const timeRemainEl = document.getElementById("time-remain");
const progressFillEl = document.getElementById("progress-fill");
const btnPrevEl = document.getElementById("btn-prev");
const btnPlayEl = document.getElementById("btn-play");
const btnNextEl = document.getElementById("btn-next");

const dockBtns = Array.from(document.querySelectorAll(".dock-btn[data-page]"));
const pages = {
  music: document.getElementById("page-music"),
  pomo: document.getElementById("page-pomo"),
  calendar: document.getElementById("page-calendar"),
  widgets: document.getElementById("page-widgets"),
  prayer: document.getElementById("page-prayer"),
  shelf: document.getElementById("page-shelf"),
  todo: document.getElementById("page-todo"),
};
const btnCompactToggleEl = document.getElementById("btn-compact-toggle");

const calMonthEl = document.getElementById("cal-month");
const calGridEl = document.getElementById("cal-grid");
const calDowEl = document.getElementById("cal-dow");
const calDayEl = document.getElementById("cal-day");

// --- RING SETUP ---
const BAT_R = 8.5;
const BAT_C = 2 * Math.PI * BAT_R;
batRingEls.forEach((el) => {
  if (el) {
    el.style.strokeDasharray = BAT_C;
    el.style.strokeDashoffset = BAT_C;
  }
});

// --- POLLING (dipakai semua poll di bawah) ---
// Panggilan berikutnya dijadwalkan SETELAH yang sekarang selesai, jadi tidak pernah menumpuk
// kalau Rust sedang lambat (dulu setInterval tetap menembak walau panggilan sebelumnya belum balik).
function loop(fn, ms) {
  const run = async () => {
    try {
      await fn();
    } catch (_) {}
    setTimeout(run, typeof ms === "function" ? ms() : ms);
  };
  run();
}

// Interval (ms). Naikkan kalau mau lebih hemat, turunkan kalau terasa kurang responsif.
const isNotchedDisplay = () => document.documentElement.hasAttribute("data-notched-display");
const POLL_CURSOR_MS = 120;
const POLL_NOTCH_CURSOR_MS = 40;
const POLL_FOREGROUND_MS = 800; // island menciut saat ada aplikasi di depan (dulu 400)
const POLL_DESKTOP_MS = 800; // island muncul saat di desktop (dulu 400)
const POLL_MEDIA_MS = 1500;

// --- CLICK-THROUGH PASSTHROUGH ---
// Kotak island disimpan (cache) dan hanya dihitung ulang saat ukurannya berubah. Dulu
// getBoundingClientRect() dipanggil tiap 80 ms, dan tiap ada animasi itu memaksa layout ulang.
let islandRect = island ? island.getBoundingClientRect() : null;
const compactView = island?.querySelector(".compact-view");
let compactRect = compactView?.getBoundingClientRect();
if (island) {
  const refreshRect = () => {
    islandRect = island.getBoundingClientRect();
    compactRect = compactView?.getBoundingClientRect();
  };
  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver(refreshRect);
    observer.observe(island, { box: "border-box" });
    if (compactView) observer.observe(compactView, { box: "border-box" });
  }
  window.addEventListener("resize", refreshRect);
}

async function pollCursorPassthrough() {
  if (!island || !islandRect) return;
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;

  const rect = islandRect;
  const nativeHover = isNotchedDisplay();
  const header = nativeHover ? compactRect : null;
  const tucked = island.classList.contains("tucked");
  const padX = tucked ? 30 : 0;
  const padY = tucked ? 6 : 0;
  try {
    const inside = await invoke("sync_cursor_passthrough", {
      left: rect.left - padX,
      top: header?.bottom ?? rect.top,
      right: rect.right + padX,
      bottom: rect.bottom + padY,
      notchHeader: header && [header.left, header.top, header.right, header.bottom],
    });
    if (nativeHover !== isNotchedDisplay()) return;
    if (inside !== cursorNear) {
      cursorNear = inside;
      if (nativeHover) {
        // AppKit reads the pointer even while the window is passing events through.
        if (inside) {
          if (!hoverDismissed) openIsland();
        } else {
          hoverDismissed = false;
          scheduleCollapse();
        }
      } else {
        syncTuck();
      }
    }
  } catch (_) {}
}

// --- HOVER & EXPAND STATE ---
let isHovered = false;
let collapseTimer = null;
let hoverDismissed = false;
let peeking = false;
let peekTimer = null;
let lastTitle = null;

// Dock (ikon halaman) disembunyikan; hanya muncul saat kursor ada di area titik halaman
// (bawah-tengah island). Kursor naik ke konten → dock menutup lagi.
const DOCK_ZONE_Y = 148; // px dari atas island = batas bawah konten halaman
const DOCK_ZONE_HALF_W = 110; // setengah lebar area pemicu, dihitung dari tengah island
const DOCK_OPEN_DELAY = 120; // ms, supaya kursor yang lewat sekilas tidak membuka dock
let dockWanted = false;
let dockTimer = null;

// Island melebar otomatis saat user tidak sedang di dalam aplikasi (fokus di desktop / taskbar).
// false (bawaan) = di desktop island tampil sebagai pill compact (ring baterai · jam · wave),
// dan baru melebar saat kursor diarahkan ke island. Ubah ke true untuk membuka otomatis.
const DESKTOP_AUTO_SHOW = false;
const DESKTOP_SHOW_DELAY = 500; // ms, supaya tidak berkedip saat pindah antar jendela
let onDesktop = false; // fokus ada di desktop / taskbar
let desktopShow = false; // island sedang dibuka otomatis
let desktopDismissed = false; // user menutup manual → jangan dibuka lagi sampai masuk aplikasi
let desktopTimer = null;

// Pengingat (Pomodoro / baterai lemah): island dipaksa melebar selama pengingat tampil
let alerting = false;
const alertSources = new Set();
function setAlert(src, on) {
  if (on) alertSources.add(src);
  else alertSources.delete(src);
  alerting = alertSources.size > 0;
  syncExpandState();
}
window.addEventListener("pomo-alert", (e) =>
  setAlert("pomo", Boolean(e.detail?.active)),
);
window.addEventListener("island-alert", (e) =>
  setAlert("battery", Boolean(e.detail?.active)),
);

// HUD volume / kecerahan (lihat hud.js): island membuka sebentar jadi bar kecil
let hudShow = false;
window.addEventListener("island-hud", (e) => {
  hudShow = Boolean(e.detail?.active);
  syncExpandState();
});

// Shelf (lihat shelf.js): file / teks diseret ke island → island membuka dan pindah ke halaman Shelf.
// "island-hold" = island ditahan terbuka selama dialog pilih file / editor teks tampil.
let dragShow = false;
let holdOpen = false;
let pageBeforeDrag = null;
window.addEventListener("shelf-drag", (e) => {
  const { active, dropped } = e.detail || {};
  if (active) {
    dragShow = true;
    if (currentPage !== "shelf") {
      pageBeforeDrag = currentPage;
      switchPage("shelf");
    }
  } else {
    dragShow = false;
    if (dropped) {
      // dilepas di atas island: kursor memang ada di dalam, jadi anggap sedang di-hover
      clearTimeout(collapseTimer);
      collapseTimer = null;
      isHovered = true;
      pageBeforeDrag = null;
    } else if (pageBeforeDrag) {
      switchPage(pageBeforeDrag); // batal / kursor pergi → kembali ke halaman semula
      pageBeforeDrag = null;
    }
  }
  syncExpandState();
});
window.addEventListener("island-hold", (e) => {
  holdOpen = Boolean(e.detail?.active);
  syncExpandState();
});

// Lirik menyala = island tetap terbuka (tidak ikut menutup saat kursor pergi) supaya lirik terus terlihat,
// juga di atas aplikasi lain. Tombol lirik dimatikan / tombol "tutup ke compact" melepasnya.
function lyricsPinned() {
  return (
    lyricsOn && currentPage === "music" && currentTrack.title !== "Not Playing"
  );
}

function syncExpandState() {
  if (!island) return;
  const otherReason =
    isHovered || peeking || desktopShow || alerting || dragShow || holdOpen;
  island.classList.toggle("expanded", otherReason || hudShow);
  // lirik menempel tanpa ada alasan lain membuka island → pill kecil berisi satu baris lirik
  island.classList.toggle(
    "pill-mode",
    lyricsPinned() && !(otherReason || hudShow),
  );
  island.classList.toggle("hud-mode", hudShow && !otherReason);
  island.classList.toggle("dock-open", isHovered && dockWanted);
  syncTuck();
}

// --- MENGECIL SAAT ADA APLIKASI DI DEPAN ---
let appCovering = false;
let cursorNear = false;
let tuckTimer = null;

function wantsTuck() {
  return (
    appCovering &&
    !isHovered &&
    !peeking &&
    !cursorNear &&
    !alerting &&
    !hudShow &&
    !dragShow &&
    !holdOpen &&
    !lyricsPinned()
  );
}

function syncTuck() {
  if (!island) return;
  if (!wantsTuck()) {
    clearTimeout(tuckTimer);
    tuckTimer = null;
    island.classList.remove("tucked");
    return;
  }
  if (island.classList.contains("tucked") || tuckTimer) return;
  tuckTimer = setTimeout(() => {
    tuckTimer = null;
    island.classList.toggle("tucked", wantsTuck());
  }, 700);
}

async function pollForeground() {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  try {
    const covering = await invoke("get_foreground_cover");
    if (covering === null || covering === undefined) return;
    if (covering !== appCovering) {
      appCovering = covering;
      syncTuck();
    }
  } catch (_) {}
}

// --- MUNCUL SAAT TIDAK DI DALAM APLIKASI ---
function syncDesktopShow() {
  const want = DESKTOP_AUTO_SHOW && onDesktop && !desktopDismissed;
  if (!want) {
    clearTimeout(desktopTimer);
    desktopTimer = null;
    if (desktopShow) {
      desktopShow = false;
      syncExpandState();
    }
    return;
  }
  if (desktopShow || desktopTimer) return;
  desktopTimer = setTimeout(() => {
    desktopTimer = null;
    desktopShow = DESKTOP_AUTO_SHOW && onDesktop && !desktopDismissed;
    if (desktopShow) syncExpandState();
  }, DESKTOP_SHOW_DELAY);
}

async function pollDesktop() {
  if (!DESKTOP_AUTO_SHOW) return;
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  try {
    const v = await invoke("get_on_desktop");
    if (v === null || v === undefined) return; // island sendiri aktif → pakai status lama
    if (v !== onDesktop) {
      onDesktop = v;
      if (!v) desktopDismissed = false; // masuk aplikasi → boleh muncul lagi nanti
      syncDesktopShow();
    }
  } catch (_) {}
}

// Lagu berganti: island membuka sebentar tanpa dock
function peek() {
  if (appCovering) return;
  peeking = true;
  syncExpandState();
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => {
    peeking = false;
    syncExpandState();
  }, 4000);
}

function openIsland() {
  clearTimeout(collapseTimer);
  collapseTimer = null;
  if (isHovered) return;
  isHovered = true;
  renderCalendar(true);
  syncExpandState();
}

function scheduleCollapse() {
  if (!isHovered || collapseTimer !== null) return;
  collapseTimer = setTimeout(() => {
    collapseTimer = null;
    isHovered = false;
    dockWanted = false;
    clearTimeout(dockTimer);
    dockTimer = null;
    syncExpandState();
  }, 240);
}

if ("MutationObserver" in window) {
  new MutationObserver(() => {
    cursorNear = false;
    hoverDismissed = false;
    scheduleCollapse();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-notched-display"],
  });
}

island?.addEventListener("mouseenter", () => {
  if (!isNotchedDisplay()) openIsland();
});

island?.addEventListener("mouseleave", () => {
  if (!isNotchedDisplay()) scheduleCollapse();
});

island?.addEventListener("click", (event) => {
  if (!isNotchedDisplay()) return;
  if (event.target.closest(".compact-view") || !island.classList.contains("expanded")) {
    if (event.detail > 0) cursorNear = true;
    hoverDismissed = false;
    openIsland();
  }
});

// pemilih widget lebih tinggi (lihat styles.css), jadi area pemicu dock ikut turun
function dockZoneY() {
  return island?.classList.contains("wg-editing") ? 168 : DOCK_ZONE_Y;
}

function setDockWanted(v) {
  clearTimeout(dockTimer);
  dockTimer = null;
  if (dockWanted === v) return;
  dockWanted = v;
  syncExpandState();
}

island?.addEventListener("mousemove", (e) => {
  if (!isHovered || !island.classList.contains("expanded")) return;
  const r = islandRect || island.getBoundingClientRect();
  const contentTop = isNotchedDisplay() && compactRect ? compactRect.bottom : r.top;
  const y = e.clientY - contentTop;
  const dx = Math.abs(e.clientX - (r.left + r.width / 2));
  const zoneY = dockZoneY();

  if (dockWanted) {
    if (y < zoneY) setDockWanted(false); // kembali ke konten → sembunyikan dock
    return;
  }
  if (y >= zoneY && dx <= DOCK_ZONE_HALF_W) {
    dockTimer ||= setTimeout(() => {
      dockTimer = null;
      if (isHovered) setDockWanted(true);
    }, DOCK_OPEN_DELAY);
  } else if (dockTimer) {
    clearTimeout(dockTimer);
    dockTimer = null;
  }
});

btnCompactToggleEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  clearTimeout(collapseTimer);
  collapseTimer = null;
  hoverDismissed = isNotchedDisplay() && cursorNear;
  isHovered = false;
  dockWanted = false;
  clearTimeout(dockTimer);
  dockTimer = null;
  holdOpen = false;
  dragShow = false;
  if (lyricsOn) setLyrics(false); // lirik yang menempel ikut dilepas
  desktopDismissed = true;
  syncDesktopShow();
  syncExpandState();
});

// --- BOTTOM DOCK NAVIGATION ---
const pageKeys = [
  "music",
  "pomo",
  "calendar",
  "widgets",
  "prayer",
  "shelf",
  "todo",
];
const dotEls = Array.from(document.querySelectorAll(".page-dots span"));
let currentPage = "music";

function switchPage(pageKey) {
  currentPage = pageKey;
  dotEls.forEach((d, i) =>
    d.classList.toggle("active", pageKeys[i] === pageKey),
  );
  Object.entries(pages).forEach(([key, el]) => {
    el?.classList.toggle("active", key === pageKey);
  });
  dockBtns.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.page === pageKey);
  });
  setWidgetsActive(pageKey === "widgets");
  setPrayerActive(pageKey === "prayer");
  setShelfActive(pageKey === "shelf");
  setTodoActive(pageKey === "todo");
  syncLyricsView();
  island?.classList.toggle("music-view", pageKey === "music"); // halaman musik aktif (lihat styles.css)
  island?.classList.toggle("pomo-view", pageKey === "pomo"); // island melebar (lihat pomodoro.css)
  island?.classList.toggle("shelf-view", pageKey === "shelf"); // island melebar (lihat shelf.css)
  island?.classList.toggle("todo-view", pageKey === "todo"); // island melebar (lihat todo.css)
  syncExpandState(); // lirik hanya "menempel" di halaman musik
}

dockBtns.forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (btn.dataset.page) {
      switchPage(btn.dataset.page);
    }
  });
});

function stepPage(dir) {
  const i = pageKeys.indexOf(currentPage) + dir;
  switchPage(pageKeys[(i + pageKeys.length) % pageKeys.length]);
}

document.querySelectorAll(".nav-arrow").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    stepPage(Number(btn.dataset.dir));
  });
});

// --- GESER HALAMAN DENGAN TOUCHPAD ---
// Geser dua jari ke samping di atas island (event wheel dengan deltaX) = pindah halaman.
// Satu geseran = satu halaman: setelah pindah, gerakan lanjutan (inersia touchpad) diabaikan
// sampai jari benar-benar berhenti. Arah mengikuti pengaturan scroll Windows kamu.
const SWIPE_THRESHOLD = 50; // jumlah deltaX yang dibutuhkan untuk memicu pindah halaman
const SWIPE_QUIET_MS = 140; // jeda tanpa event = geseran dianggap selesai
let swipeAcc = 0;
let swipeLocked = false;
let swipeQuietTimer = null;

island?.addEventListener(
  "wheel",
  (e) => {
    if (!island.classList.contains("expanded")) return;
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return; // hanya geseran horizontal
    e.preventDefault();

    clearTimeout(swipeQuietTimer);
    swipeQuietTimer = setTimeout(() => {
      swipeAcc = 0;
      swipeLocked = false;
    }, SWIPE_QUIET_MS);

    if (swipeLocked) return;
    swipeAcc += e.deltaX;
    if (Math.abs(swipeAcc) >= SWIPE_THRESHOLD) {
      stepPage(swipeAcc > 0 ? 1 : -1);
      swipeAcc = 0;
      swipeLocked = true;
    }
  },
  { passive: false },
);

// --- CLOCK & DATE ---
function updateClockAndDate() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const clockStr = `${hh}:${mm}`;

  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const dateStr = `${days[now.getDay()]} ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}`;

  // tulis ke DOM hanya kalau berubah (jam: sekali semenit, tanggal: sekali sehari)
  if (clockStr !== lastClockStr) {
    lastClockStr = clockStr;
    if (compactClockEl) compactClockEl.textContent = clockStr;
    expandedClockEls.forEach((el) => (el.textContent = clockStr));
  }
  if (dateStr !== lastDateStr) {
    lastDateStr = dateStr;
    expandedDateEls.forEach((el) => (el.textContent = dateStr));
  }
}
let lastClockStr = "";
let lastDateStr = "";

// --- BATTERY ---
// Pengingat sekali saat baterai turun ke 10% (tidak sedang mengisi). Muncul lagi setelah
// baterai naik di atas 15% atau charger dicolok.
const LOW_BATTERY_ALERT = 10;
let lowBatteryShown = false;

function checkLowBattery(pct, charging) {
  if (charging || pct > LOW_BATTERY_ALERT + 5) {
    if (lowBatteryShown) hideLowBattery();
    lowBatteryShown = false;
    return;
  }
  if (pct <= LOW_BATTERY_ALERT && !lowBatteryShown) {
    lowBatteryShown = true;
    showLowBattery(pct);
  }
}

function renderBattery(levelRatio, charging) {
  const pct = Math.max(0, Math.min(100, Math.round(levelRatio * 100)));
  const offset = BAT_C - (pct / 100) * BAT_C;

  batRingEls.forEach((el) => {
    if (el) el.style.strokeDashoffset = offset;
  });

  if (calBatDetailEl) {
    calBatDetailEl.textContent = charging ? `Charging · ${pct}%` : `${pct}%`;
  }
  batPctEls.forEach((el) => (el.textContent = `${pct}%`));
  checkLowBattery(pct, charging);

  if (!island) return;
  island.classList.remove("charging", "low");
  if (charging) {
    island.classList.add("charging");
  } else if (pct <= 20) {
    island.classList.add("low");
  }
}

async function initBattery() {
  if ("getBattery" in navigator) {
    const bat = await navigator.getBattery();
    const update = () => {
      renderBattery(bat.level, bat.charging);
      setBattery(bat);
    };
    update();
    bat.addEventListener("levelchange", update);
    bat.addEventListener("chargingchange", update);
    bat.addEventListener("chargingtimechange", update);
    bat.addEventListener("dischargingtimechange", update);
  } else {
    renderBattery(0.85, true);
    setBattery({
      level: 0.85,
      charging: true,
      chargingTime: Infinity,
      dischargingTime: Infinity,
    });
  }
}

// --- MEDIA SESSION (posisi nyata, kontrol, lirik) ---
let currentTrack = {
  title: "Not Playing",
  artist: "YouTube Music",
  album: "",
  isPlaying: false,
  coverUrl: null,
};

let isPollingMedia = false;
let coverRawKey = ""; // "judul|artis" (mentah dari Rust) milik sampul yang sedang dipegang
let totalSec = 0;
let posBase = 0;
let posStamp = performance.now();
let holdPlayUntil = 0;

const btnLyricsEl = document.getElementById("btn-lyrics");
const pillLyricEl = document.getElementById("pill-lyric");
const pillCoverEl = document.getElementById("pill-cover");
const lyricPrevEl = document.getElementById("lyric-prev");
const lyricCurEl = document.getElementById("lyric-cur");
const lyricNextEl = document.getElementById("lyric-next");

function formatMinSec(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(s / 60)).padStart(2, "0");
  const rem = String(s % 60).padStart(2, "0");
  return `${m}:${rem}`;
}

function setPos(sec) {
  posBase = sec;
  posStamp = performance.now();
}

function currentPos() {
  if (!currentTrack.isPlaying) return posBase;
  const p = posBase + (performance.now() - posStamp) / 1000;
  return totalSec > 0 ? Math.min(p, totalSec) : p;
}

/* =================== WARNA DARI COVER ===================
 * Warna dominan cover lagu yang sedang diputar dipakai untuk gradasi bawah mode lirik
 * (--lyric-glow = ujung bawah, --lyric-mid = peralihan gelap di tengah; lihat styles.css).
 * Cover diperkecil ke kanvas 40×40, piksel dikelompokkan per rona (12 kelompok),
 * lalu kelompok paling "berwarna" menang. Hasilnya dijaga gelap-sedang supaya teks
 * putih tetap terbaca; cover abu-abu / tanpa cover jatuh ke biru bawaan.
 */
const DEFAULT_GLOW = "#1650b8";
const DEFAULT_MID = "#071a4d";
const MAX_GLOW_LUMA = 0.17; // luminans maksimum (WCAG) — kontras teks putih ≥ ~4.5:1 di batas ini

function srgbLuma(r, g, b) {
  const f = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0,
    g = 0,
    b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255].map((v) =>
    Math.max(0, Math.min(255, Math.round(v))),
  );
}

const rgbCss = ([r, g, b]) => `rgb(${r}, ${g}, ${b})`;

/** Warna dominan gambar → { glow, mid } (string CSS), atau null kalau gambar tidak bisa dibaca. */
function accentFromImage(img) {
  const N = 40;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = N;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, N, N);
  const { data } = ctx.getImageData(0, 0, N, N); // melempar error kalau kanvas "tainted"

  const BINS = 12;
  const bins = Array.from({ length: BINS }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let n = 0;
  let lightSum = 0;
  let chromaSum = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    const [h, s, l] = rgbToHsl(r, g, b);
    n++;
    lightSum += l;
    // bobot = seberapa "berwarna" piksel itu; putih / hitam / abu-abu nyaris tak bernilai
    const w = s * (1 - Math.abs(2 * l - 1));
    chromaSum += w;
    if (w < 0.06) continue;
    const bin = bins[Math.floor(h / (360 / BINS)) % BINS];
    bin.w += w;
    bin.r += r * w;
    bin.g += g * w;
    bin.b += b * w;
  }
  if (n === 0) return null;

  const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
  let base;
  if (best.w / n < 0.03) {
    // cover hampir tanpa warna (hitam-putih / abu-abu): glow abu-abu mengikuti terang rata-rata
    const l = Math.max(0.2, Math.min(0.45, (lightSum / n) * 0.9));
    base = hslToRgb(0, 0, l);
  } else {
    const [h, s, l] = rgbToHsl(
      best.r / best.w,
      best.g / best.w,
      best.b / best.w,
    );
    let sat = Math.max(0.5, Math.min(0.9, s * 1.1)); // cukup pekat supaya terasa seperti "glow"
    let light = Math.max(0.3, Math.min(0.5, l));
    base = hslToRgb(h, sat, light);
    // turunkan terang sampai teks putih tetap terbaca (kuning/hijau muda paling sering kena)
    while (srgbLuma(...base) > MAX_GLOW_LUMA && light > 0.16) {
      light -= 0.02;
      base = hslToRgb(h, sat, light);
    }
  }
  const mid = base.map((v) => Math.round(v * 0.35));
  return { glow: rgbCss(base), mid: rgbCss(mid) };
}

function applyAccent(accent) {
  if (!island) return;
  island.style.setProperty("--lyric-glow", accent?.glow ?? DEFAULT_GLOW);
  island.style.setProperty("--lyric-mid", accent?.mid ?? DEFAULT_MID);
}

let shownCover = null; // cover yang sedang terpasang di <img>; mencegah src di-set ulang tiap polling

coverImgEl?.addEventListener("load", () => {
  let accent = null;
  try {
    accent = accentFromImage(coverImgEl);
  } catch (_) {
    // gambar lintas-origin / tidak bisa dibaca → pakai warna bawaan
  }
  applyAccent(accent);
});

coverImgEl?.addEventListener("error", () => applyAccent(null));

function renderMusic() {
  if (trackTitleEl)
    trackTitleEl.textContent = currentTrack.title || "Not Playing";
  if (trackArtistEl)
    trackArtistEl.textContent = currentTrack.artist || "YouTube Music";
  if (trackAlbumEl) trackAlbumEl.textContent = currentTrack.album || "";
  btnPlayEl?.classList.toggle("is-paused", !currentTrack.isPlaying);

  if (coverImgEl && coverBoxEl) {
    const cover = currentTrack.coverUrl || null;
    if (cover !== shownCover) {
      shownCover = cover;
      if (pillCoverEl) {
        if (cover) pillCoverEl.src = cover;
        else pillCoverEl.removeAttribute("src");
        pillCoverEl.parentElement?.classList.toggle(
          "has-cover",
          Boolean(cover),
        );
      }
      if (compactCoverImgEl) {
        if (cover) compactCoverImgEl.src = cover;
        else compactCoverImgEl.removeAttribute("src");
        compactCoverEl?.classList.toggle("has-cover", Boolean(cover));
      }
      if (cover) {
        coverImgEl.src = cover; // warna aksen dihitung di event "load"
      } else {
        coverImgEl.removeAttribute("src");
        applyAccent(null);
      }
    }
    coverBoxEl.classList.toggle("has-cover", Boolean(cover));
  }
  island?.classList.toggle("playing", Boolean(currentTrack.isPlaying));
}

function renderProgress() {
  const open = island?.classList.contains("expanded");
  if (!open && !island?.classList.contains("pill-mode")) return;
  const pos = currentPos();
  if (!open) return renderLyricLine(pos); // pill: hanya baris lirik yang perlu diperbarui
  const ratio = totalSec > 0 ? Math.min(1, pos / totalSec) : 0;
  // transform (GPU) bukan width: animasi width memaksa layout ulang tiap frame selama island terbuka
  if (progressFillEl) progressFillEl.style.transform = `scaleX(${ratio})`;
  if (timeElapsedEl) timeElapsedEl.textContent = formatMinSec(pos);
  if (timeRemainEl)
    timeRemainEl.textContent =
      totalSec > 0 ? `-${formatMinSec(totalSec - pos)}` : "--:--";
  renderLyricLine(pos);
}

let lyricsOn = false;
let lyricLines = [];
let lyricsState = "idle"; // idle | loading | ready | none
let lyricsKey = "";

function parseLrc(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const line = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of stamps) {
      out.push({ t: Number(m[1]) * 60 + Number(m[2]), text: line });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

async function loadLyrics() {
  const invoke = window.__TAURI__?.core?.invoke;
  // durasi ikut kunci: sering baru terbaca setelah judul, dan versi lirik dipilih berdasarkan durasi
  const key = `${currentTrack.title}|${currentTrack.artist}|${Math.round(totalSec)}`;
  if (!invoke || currentTrack.title === "Not Playing" || key === lyricsKey)
    return;

  lyricsKey = key;
  lyricLines = [];
  lyricsState = "loading";
  try {
    const res = await invoke("fetch_lyrics", {
      title: currentTrack.title,
      artist: currentTrack.artist,
      duration: totalSec,
    });
    if (key !== lyricsKey) return;
    lyricLines = res?.synced ? parseLrc(res.synced) : [];
    lyricsState = lyricLines.length ? "ready" : "none";
  } catch (_) {
    if (key === lyricsKey) lyricsState = "none";
  }
}

// Mode lirik (layout 2 kolom, island melebar) hanya saat tombol lirik menyala DAN halaman musik terbuka.
function syncLyricsView() {
  island?.classList.toggle("lyrics-view", lyricsOn && currentPage === "music");
}

function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

// prev = baris sebelumnya (redup), cur = baris sekarang (tebal), next = baris berikutnya (pudar)
function setLyric(prev, cur, next, isNote = false) {
  if (lyricCurEl && lyricCurEl.textContent !== cur) {
    lyricCurEl.textContent = cur;
    lyricCurEl.classList.remove("swap");
    void lyricCurEl.offsetWidth;
    lyricCurEl.classList.add("swap");
  }
  lyricCurEl?.classList.toggle("is-note", isNote);
  if (pillLyricEl && pillLyricEl.textContent !== cur) {
    pillLyricEl.textContent = cur;
    pillLyricEl.classList.remove("swap");
    void pillLyricEl.offsetWidth;
    pillLyricEl.classList.add("swap");
  }
  pillLyricEl?.classList.toggle("is-note", isNote);
  setText(lyricPrevEl, prev);
  setText(lyricNextEl, next);
}

function renderLyricLine(pos) {
  if (!lyricsOn) return;
  if (currentTrack.title === "Not Playing")
    return setLyric("", "Belum ada lagu diputar", "", true);
  if (lyricsState === "loading")
    return setLyric("", "Mencari lirik…", "", true);
  if (lyricsState !== "ready")
    return setLyric("", "Lirik tidak ditemukan", "", true);

  let i = -1;
  for (let k = 0; k < lyricLines.length && lyricLines[k].t <= pos + 0.25; k++) {
    i = k;
  }
  const cur = i >= 0 ? lyricLines[i].text || "♪" : "♪";
  setLyric(
    i > 0 ? lyricLines[i - 1].text : "",
    cur,
    lyricLines[i + 1]?.text || "",
  );
}

// Peralihan mode lirik: isi memudar (.lyrics-swap) → saat tak terlihat layout berganti dan
// cangkang island mulai melebar / menyempit → isi muncul lagi. Tanpa ini layout langsung
// loncat ke bentuk akhir selagi island masih beranimasi.
const LYRICS_FADE_MS = 110;
let lyricsSwapTimer = null;

function setLyricsView(animate) {
  clearTimeout(lyricsSwapTimer);
  const reduce = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  if (!animate || reduce || !island?.classList.contains("expanded")) {
    island?.classList.remove("lyrics-swap");
    syncLyricsView();
    renderLyricLine(currentPos());
    return;
  }
  island.classList.add("lyrics-swap");
  lyricsSwapTimer = setTimeout(() => {
    syncLyricsView();
    renderLyricLine(currentPos());
    requestAnimationFrame(() => island.classList.remove("lyrics-swap"));
  }, LYRICS_FADE_MS);
}

function setLyrics(on) {
  lyricsOn = on;
  island?.classList.toggle("lyrics-on", on);
  btnLyricsEl?.classList.toggle("on", on);
  if (on) {
    if (lyricsState === "none") lyricsKey = "";
    loadLyrics();
  }
  setLyricsView(true);
  syncExpandState(); // menyala → island menempel terbuka; mati → boleh menutup lagi
}

btnLyricsEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  setLyrics(!lyricsOn);
});

// --- POLLING & KONTROL ---
async function pollMedia() {
  if (isPollingMedia) return;
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;

  isPollingMedia = true;
  try {
    // knownCover: sampul lagu ini sudah dipegang → Rust tidak perlu membaca & mengirim ulang gambarnya
    // (base64, bisa ratusan KB tiap 1,5 detik). Rust lama yang belum mengenal argumen ini tetap jalan biasa.
    const data = await invoke("get_media_session", {
      knownCover: coverRawKey || null,
    });
    if (data && data.title) {
      const holding = performance.now() < holdPlayUntil;
      const rawKey = `${data.title}|${data.artist || ""}`;
      let coverUrl = data.cover_url || null;
      if (coverUrl) coverRawKey = rawKey;
      else if (rawKey === coverRawKey)
        coverUrl = currentTrack.coverUrl; // lagu sama, sampul tidak dikirim ulang → pakai yang ada
      else coverRawKey = "";
      currentTrack = {
        title: data.title,
        artist: data.artist || "YouTube Music",
        album: data.album || "",
        isPlaying: holding ? currentTrack.isPlaying : Boolean(data.is_playing),
        coverUrl,
      };
      totalSec = Number(data.duration_sec) || 0;
      setPos(Number(data.position_sec) || 0);
    } else {
      coverRawKey = "";
      currentTrack = {
        title: "Not Playing",
        artist: "YouTube Music",
        album: "",
        isPlaying: false,
        coverUrl: null,
      };
      totalSec = 0;
      setPos(0);
    }

    if (
      currentTrack.title !== lastTitle &&
      currentTrack.title !== "Not Playing"
    )
      peek();
    lastTitle = currentTrack.title;

    renderMusic();
    renderProgress();
    if (lyricsOn) loadLyrics();
  } catch (_) {
  } finally {
    isPollingMedia = false;
  }
}

async function mediaControl(action) {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  try {
    await invoke("media_control", { action });
  } catch (_) {}
  setTimeout(pollMedia, 400);
}

btnPlayEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  setPos(currentPos());
  currentTrack.isPlaying = !currentTrack.isPlaying;
  holdPlayUntil = performance.now() + 1200;
  renderMusic();
  mediaControl("toggle");
});

btnNextEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  setPos(0);
  mediaControl("next");
});

btnPrevEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  setPos(0);
  mediaControl("prev");
});

// lirik butuh 250 ms; tanpa mode lirik cukup 2× per detik (renderProgress sendiri berhenti kalau island tertutup)
(function progressTick() {
  renderProgress();
  setTimeout(progressTick, lyricsOn ? 250 : 500);
})();

// --- CALENDAR (grid bulanan) ---
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
let calView = null;

function renderCalendar(resetToToday = false) {
  if (!calMonthEl || !calGridEl) return;
  const now = new Date();
  if (resetToToday || !calView) {
    calView = { y: now.getFullYear(), m: now.getMonth() };
  }
  const { y, m } = calView;

  calMonthEl.textContent = `${MONTH_NAMES[m]} ${y}`;
  if (calDowEl) calDowEl.textContent = WEEKDAY_NAMES[now.getDay()];
  if (calDayEl) calDayEl.textContent = now.getDate();

  const offset = new Date(y, m, 1).getDay();
  const total = new Date(y, m + 1, 0).getDate();
  const isThisMonth = y === now.getFullYear() && m === now.getMonth();

  let html = "<span></span>".repeat(offset);
  for (let d = 1; d <= total; d++) {
    const today = isThisMonth && d === now.getDate();
    html += `<span class="cal-cell${today ? " today" : ""}">${d}</span>`;
  }
  calGridEl.innerHTML = html;
}

document.querySelectorAll(".cal-nav").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const next = new Date(calView.y, calView.m + Number(btn.dataset.dir), 1);
    calView = { y: next.getFullYear(), m: next.getMonth() };
    renderCalendar();
  });
});

updateClockAndDate();
// jam berganti sekali semenit → bangun tepat di pergantian menit (dulu tiap detik). Tidur dibatasi
// 15 detik supaya jam cepat benar lagi kalau komputer baru bangun dari sleep / jam sistem diubah.
(function clockTick() {
  const untilNextMinute = 60000 - (Date.now() % 60000) + 20;
  setTimeout(
    () => {
      updateClockAndDate();
      clockTick();
    },
    Math.min(untilNextMinute, 15000),
  );
})();
renderCalendar(true);
renderMusic();
initBattery();
loop(pollCursorPassthrough, () => isNotchedDisplay() ? POLL_NOTCH_CURSOR_MS : POLL_CURSOR_MS);
const isWindows = /\bWindows\b/.test(navigator.userAgent);
const isMacOS = /\bMacintosh\b/.test(navigator.userAgent);
const hasMediaSession = isWindows || isMacOS;
if (hasMediaSession) loop(pollMedia, POLL_MEDIA_MS);
if (isWindows) {
  loop(pollForeground, POLL_FOREGROUND_MS);
  if (DESKTOP_AUTO_SHOW) loop(pollDesktop, POLL_DESKTOP_MS);
} else if (!hasMediaSession) {
  for (const button of [btnPrevEl, btnPlayEl, btnNextEl, btnLyricsEl]) {
    if (button) button.disabled = true;
  }
}
