// prayer.js — jadwal sholat Bondowoso (dihitung offline) + halaman "Prayer" di Island
//
// Halaman Prayer: kiri = sholat berikutnya + sisa waktu, kanan = busur matahari hari ini
// dengan lima waktu. arcMarkup() juga dipakai widget "Next prayer" (widgets.js).
//
// Waktu dasar dihitung dari koordinat Bondowoso (standar Kemenag RI, dibulatkan ke menit).
// Tiap waktu bisa digeser ± menit lewat halaman Prayer (ikon slider di samping judul), misalnya
// Dzuhur 11:24 → 11:30 = +6 menit. Koreksi disimpan di localStorage ("di.prayerAdj")
// dan dipakai SEMUA fitur lewat getPrayerTimes() / prayerList(): halaman Prayer,
// widget "Next prayer", hitung mundur, dan highlight sholat berikutnya.
// Koreksi berupa selisih menit, jadi ikut berlaku di hari-hari berikutnya
// (jadwal tetap bergeser per hari mengikuti perhitungan astronomi).

/* =================== KONFIGURASI =================== */
export const LOCATION = { city: "Bondowoso", lat: -7.9135, lon: 113.8219 };

// Kemenag RI: Subuh 20°, Isya 18°, Ashar mazhab Syafi'i, ihtiyati +2 menit.
const METHOD = { fajrAngle: 20, ishaAngle: 18, asrFactor: 1, ihtiyati: 2 };
const MAX_ADJ = 60; // batas koreksi per sholat (menit)

export const PRAYERS = [
  { key: "fajr", name: "Subuh" },
  { key: "dhuhr", name: "Dzuhur" },
  { key: "asr", name: "Ashar" },
  { key: "maghrib", name: "Maghrib" },
  { key: "isha", name: "Isya" },
];

/* =================== UTIL =================== */
const pad = (n) => String(n).padStart(2, "0");
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const dayKey = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtHM = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** 28_020 detik → "7 h 47 min". */
export function fmtCountdown(sec) {
  const m = Math.max(0, Math.ceil(sec / 60));
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

/* =================== ASTRONOMI =================== */
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const sin = (d) => Math.sin(rad(d));
const cos = (d) => Math.cos(rad(d));
const tan = (d) => Math.tan(rad(d));
const arcsin = (x) => deg(Math.asin(x));
const arccos = (x) => deg(Math.acos(clamp(x, -1, 1)));
const arctan2 = (y, x) => deg(Math.atan2(y, x));
const arccot = (x) => deg(Math.atan(1 / x));
const fixAngle = (a) => ((a % 360) + 360) % 360;
const fixHour = (h) => ((h % 24) + 24) % 24;

function julian(y, m, d) {
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return (
    Math.floor(365.25 * (y + 4716)) +
    Math.floor(30.6001 * (m + 1)) +
    d +
    B -
    1524.5
  );
}

function sunPosition(jd) {
  const D = jd - 2451545.0;
  const g = fixAngle(357.529 + 0.98560028 * D);
  const q = fixAngle(280.459 + 0.98564736 * D);
  const L = fixAngle(q + 1.915 * sin(g) + 0.02 * sin(2 * g));
  const e = 23.439 - 0.00000036 * D;
  const RA = fixHour(arctan2(cos(e) * sin(L), cos(L)) / 15);
  return { decl: arcsin(sin(e) * sin(L)), eqt: q / 15 - RA };
}

/** Waktu dasar satu hari (belum dikoreksi), pas di menit penuh → Date lokal. */
function computeBase(date) {
  const { lat, lon } = LOCATION;
  const tz = -date.getTimezoneOffset() / 60;
  const jd =
    julian(date.getFullYear(), date.getMonth() + 1, date.getDate()) - lon / 360;

  const midDay = (t) => fixHour(12 - sunPosition(jd + t).eqt);
  const angleTime = (angle, t, ccw) => {
    const { decl } = sunPosition(jd + t);
    const h =
      arccos((-sin(angle) - sin(decl) * sin(lat)) / (cos(decl) * cos(lat))) /
      15;
    return midDay(t) + (ccw ? -h : h);
  };
  const asrTime = (t) => {
    const { decl } = sunPosition(jd + t);
    const angle = -arccot(METHOD.asrFactor + tan(Math.abs(lat - decl)));
    return angleTime(angle, t, false);
  };

  let t = { fajr: 5, dhuhr: 12, asr: 13, maghrib: 18, isha: 18 };
  for (let i = 0; i < 2; i++) {
    t = {
      fajr: angleTime(METHOD.fajrAngle, t.fajr / 24, true),
      dhuhr: midDay(t.dhuhr / 24),
      asr: asrTime(t.asr / 24),
      maghrib: angleTime(0.833, t.maghrib / 24, false),
      isha: angleTime(METHOD.ishaAngle, t.isha / 24, false),
    };
  }

  const toLocal = tz - lon / 15;
  const out = {};
  for (const { key } of PRAYERS) {
    // naik ke menit penuh lalu tambah ihtiyati, seperti jadwal Kemenag
    const minutes = Math.ceil((t[key] + toLocal) * 60 - 1e-6) + METHOD.ihtiyati;
    out[key] = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      0,
      minutes,
      0,
      0,
    );
  }
  return out;
}

const baseCache = new Map();

function baseTimes(date) {
  const key = dayKey(date);
  let t = baseCache.get(key);
  if (!t) {
    if (baseCache.size > 12) baseCache.clear();
    t = computeBase(date);
    baseCache.set(key, t);
  }
  return t;
}

/* =================== KOREKSI MENIT =================== */
function sanitize(o) {
  const out = {};
  for (const { key } of PRAYERS) {
    const v = Math.round(Number(o?.[key]));
    out[key] = Number.isFinite(v) ? clamp(v, -MAX_ADJ, MAX_ADJ) : 0;
  }
  return out;
}

let adj = sanitize(load("di.prayerAdj", {}));

function nudge(key, delta) {
  const v = clamp(adj[key] + delta, -MAX_ADJ, MAX_ADJ);
  if (v === adj[key]) return;
  adj[key] = v;
  save("di.prayerAdj", adj);
  paint();
}

function resetAdjust() {
  adj = sanitize({});
  save("di.prayerAdj", adj);
  paint();
}

/* =================== API UNTUK FITUR LAIN =================== */
/** Waktu sholat satu hari (sudah termasuk koreksi) → { fajr, dhuhr, asr, maghrib, isha }. */
export function getPrayerTimes(date = new Date()) {
  const base = baseTimes(date);
  const out = {};
  for (const { key } of PRAYERS) {
    out[key] = new Date(base[key].getTime() + adj[key] * 60000);
  }
  return out;
}

/** Kemarin + hari ini + besok, supaya "sebelumnya" dan "berikutnya" selalu ada. */
export function prayerList(now = new Date()) {
  const list = [];
  for (const off of [-1, 0, 1]) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + off);
    const times = getPrayerTimes(d);
    for (const { key, name } of PRAYERS) {
      list.push({ key, name, at: times[key], off });
    }
  }
  return list;
}

/* =================== BUSUR MATAHARI =================== */
// Busur = lintasan matahari dari Subuh (kiri) sampai Isya (kanan).
//  - Posisi mendatar (x) mengikuti JAM: titik sholat dan matahari ditaruh sebanding dengan waktunya.
//  - Tinggi (y) mengikuti TINGGI MATAHARI SUNGGUHAN di langit pada jam itu (dihitung dari
//    koordinat + tanggal), jadi bentuk busur ikut menyesuaikan musim: puncak di sekitar Dzuhur,
//    dan Ashar / Maghrib / Isya duduk di ketinggian yang benar, bukan setengah lingkaran tetap.
//  - Bagian yang sudah dilewati menyala (biru → ungu), sisanya redup. Di luar jam Subuh–Isya
//    (malam) matahari ditahan di ujung dan diredupkan.

/** Tinggi matahari (derajat di atas ufuk) pada waktu lokal `date`. */
function solarAltitude(date) {
  const { lat, lon } = LOCATION;
  const tz = -date.getTimezoneOffset() / 60;
  const ut =
    date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600 - tz; // jam UT (boleh < 0 atau > 24)
  const jd =
    julian(date.getFullYear(), date.getMonth() + 1, date.getDate()) + ut / 24;
  const { decl, eqt: rawEqt } = sunPosition(jd);
  const eqt = ((((rawEqt + 12) % 24) + 24) % 24) - 12; // rapikan lompatan 24 jam
  const hourAngle = 15 * (ut + lon / 15 + eqt - 12);
  return arcsin(sin(lat) * sin(decl) + cos(lat) * cos(decl) * cos(hourAngle));
}

const CURVE_N = 48;
const curveCache = new Map();

/** Tinggi relatif (0..1) di 49 titik antara Subuh dan Isya hari itu (di-cache per hari). */
function dayCurve(now) {
  const t = getPrayerTimes(now);
  const key = `${dayKey(now)}|${t.fajr.getTime()}|${t.isha.getTime()}`;
  let c = curveCache.get(key);
  if (!c) {
    if (curveCache.size > 6) curveCache.clear();
    const span = Math.max(1, t.isha - t.fajr);
    const alt = [];
    let hi = -90;
    for (let i = 0; i <= CURVE_N; i++) {
      const a = solarAltitude(
        new Date(t.fajr.getTime() + (span * i) / CURVE_N),
      );
      alt.push(a);
      hi = Math.max(hi, a);
    }
    const lo = Math.min(alt[0], alt[CURVE_N]);
    const range = Math.max(1, hi - lo);
    c = { t, span, h: alt.map((a) => clamp((a - lo) / range, 0, 1)) };
    curveCache.set(key, c);
  }
  return c;
}

/** Tinggi relatif di posisi u (0..1) dengan interpolasi antar titik. */
function heightAt(curve, u) {
  const x = clamp(u, 0, 1) * CURVE_N;
  const i = Math.min(CURVE_N - 1, Math.floor(x));
  return curve.h[i] + (curve.h[i + 1] - curve.h[i]) * (x - i);
}

/** Posisi (0 = Subuh … 1 = Isya) tiap sholat + matahari, dan status lewat / berikutnya. */
function dayArc(now) {
  const curve = dayCurve(now);
  const { t, span } = curve;
  const at = (d) => clamp((d - t.fajr) / span, 0, 1);
  const nextIdx = PRAYERS.findIndex(({ key }) => t[key] > now); // -1 = semua sudah lewat
  return {
    curve,
    sun: at(now),
    night: now < t.fajr || now > t.isha,
    marks: PRAYERS.map(({ key }, i) => ({
      u: at(t[key]),
      state: nextIdx === i ? "next" : t[key] <= now ? "past" : "future",
    })),
  };
}

/**
 * Isi <svg> busur matahari: garis yang sudah dilewati (gradien biru → ungu) + area di bawahnya,
 * sisa garis (redup), titik lima sholat, dan matahari di posisi sekarang.
 * `id` harus unik untuk tiap <svg> yang tampil bersamaan (dipakai oleh gradient).
 * `bg` = warna latar, supaya tepi titik menyatu dengan kartu.
 */
export function arcMarkup(o, now = new Date()) {
  const {
    id,
    x0,
    x1,
    base,
    amp,
    lw = 2,
    dot = 2.6,
    core = 4.6,
    glow = 13,
    bg = "#000",
    ring = false,
  } = o;
  const { curve, sun, night, marks } = dayArc(now);
  const pt = (u) => ({
    x: x0 + (x1 - x0) * u,
    y: base - amp * heightAt(curve, u),
  });
  const f = (n) => n.toFixed(1);
  const xy = (p) => `${f(p.x)} ${f(p.y)}`;

  const s = pt(sun);
  const passed = [];
  const rest = [];
  for (let i = 0; i <= CURVE_N; i++) {
    const u = i / CURVE_N;
    if (u < sun) passed.push(pt(u));
    else if (u > sun) rest.push(pt(u));
  }
  passed.push(s); // kedua garis bertemu tepat di matahari
  rest.unshift(s);

  const path = (pts) => pts.map((p, i) => `${i ? "L" : "M"}${xy(p)}`).join("");
  const passedD = path(passed);

  const hasPassed = sun > 0;
  const hasRest = sun < 1;

  const area = hasPassed
    ? `<path d="${passedD}L${f(s.x)} ${base}L${x0} ${base}Z" fill="url(#${id}-a)"/>`
    : "";
  const restLine = hasRest
    ? `<path d="${path(rest)}" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="${lw}" stroke-linecap="round" stroke-linejoin="round"/>`
    : "";
  const passedLine = hasPassed
    ? `<path d="${passedD}" fill="none" stroke="url(#${id}-l)" stroke-width="${lw}" stroke-linecap="round" stroke-linejoin="round"/>`
    : "";

  const dots = marks
    .map(({ u, state }) => {
      const p = pt(u);
      const r = state === "next" ? dot * 1.35 : dot;
      const fill =
        state === "next" ? "#ffffff" : state === "past" ? "#8d8db3" : "#d4d4fb";
      return `<circle cx="${f(p.x)}" cy="${f(p.y)}" r="${f(r)}" fill="${fill}" stroke="${bg}" stroke-width="1"/>`;
    })
    .join("");

  const halo = ring
    ? `<circle cx="${f(s.x)}" cy="${f(s.y)}" r="${f(glow * 1.25)}" fill="none" stroke="url(#${id}-r)" stroke-width="1.2"/>`
    : "";

  return (
    `<defs>` +
    `<linearGradient id="${id}-l" gradientUnits="userSpaceOnUse" x1="${x0}" y1="0" x2="${x1}" y2="0"><stop offset="0" stop-color="#2f8bff"/><stop offset="1" stop-color="#a06bff"/></linearGradient>` +
    `<linearGradient id="${id}-a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f6bff" stop-opacity=".36"/><stop offset="1" stop-color="#2f6bff" stop-opacity="0"/></linearGradient>` +
    `<radialGradient id="${id}-s"><stop offset="0" stop-color="#fff4d6"/><stop offset=".3" stop-color="#ffc766" stop-opacity=".6"/><stop offset="1" stop-color="#ff9f0a" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="${id}-r" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".4"/></linearGradient>` +
    `</defs>` +
    area +
    restLine +
    passedLine +
    dots +
    `<g opacity="${night ? 0.45 : 1}">` +
    halo +
    `<circle cx="${f(s.x)}" cy="${f(s.y)}" r="${glow}" fill="url(#${id}-s)"/>` +
    `<circle cx="${f(s.x)}" cy="${f(s.y)}" r="${core}" fill="#fff6e0"/>` +
    `</g>`
  );
}

/* =================== UI: HALAMAN PRAYER =================== */
const ARC = { id: "shp", x0: 9, x1: 166, base: 44, amp: 38, ring: true };

const island = document.getElementById("island");
const pageEl = document.getElementById("page-prayer");

let active = false;
let editing = false;

const labels = {}; // label di bawah busur: { el, t }
const cols = {}; // kolom mode atur: { t, a }
let editBtn;
let resetBtn;
let doneBtn;
let nextLblEl;
let nextNameEl;
let nextTimeEl;
let nextInEl;
let barEl;
let arcEl;
let lastArc = "";

function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function adjText(v) {
  if (!v) return "";
  return `${v > 0 ? "+" : "−"}${Math.abs(v)}m`;
}

function paint() {
  if (!pageEl) return;
  const now = new Date();
  const list = prayerList(now);
  const i = list.findIndex((p) => p.at > now);
  if (i < 1) return;
  const next = list[i];
  const prev = list[i - 1];
  const today = getPrayerTimes(now);

  for (const { key } of PRAYERS) {
    const hm = fmtHM(today[key]);
    const l = labels[key];
    if (l) {
      setText(l.t, hm);
      l.el.classList.toggle("next", next.key === key);
    }
    const c = cols[key];
    if (c) {
      setText(c.t, hm);
      setText(c.a, adjText(adj[key]));
    }
  }

  setText(nextLblEl, next.off > 0 ? "Next, tomorrow" : "Next");
  setText(nextNameEl, next.name);
  setText(nextTimeEl, fmtHM(next.at));
  setText(nextInEl, `in ${fmtCountdown((next.at - now) / 1000)}`);
  if (barEl) {
    const f = clamp((now - prev.at) / (next.at - prev.at), 0, 1);
    barEl.style.width = `${(f * 100).toFixed(1)}%`;
  }

  if (arcEl) {
    const html = arcMarkup(ARC, now);
    if (html !== lastArc) {
      arcEl.innerHTML = html;
      lastArc = html;
    }
  }
}

let holdTimer = null;
let repeatTimer = null;

function stopHold() {
  clearTimeout(holdTimer);
  clearInterval(repeatTimer);
  holdTimer = null;
  repeatTimer = null;
}

function setEditing(on) {
  if (editing === on) return;
  editing = on;
  stopHold();
  pageEl?.classList.toggle("editing", on);
  editBtn?.setAttribute("aria-pressed", String(on));
  paint();
}

if (pageEl) {
  for (const { key } of PRAYERS) {
    const lab = pageEl.querySelector(`.sh-lab[data-k="${key}"]`);
    if (lab) labels[key] = { el: lab, t: lab.querySelector(".sh-lab-t") };
    const col = pageEl.querySelector(`.sh-col[data-k="${key}"]`);
    if (col) {
      cols[key] = {
        t: col.querySelector(".sh-t"),
        a: col.querySelector(".sh-a"),
      };
    }
  }
  editBtn = document.getElementById("sh-edit");
  resetBtn = document.getElementById("sh-reset");
  doneBtn = document.getElementById("sh-done");
  nextLblEl = document.getElementById("sh-next-lbl");
  nextNameEl = document.getElementById("sh-next-name");
  nextTimeEl = document.getElementById("sh-next-time");
  nextInEl = document.getElementById("sh-next-in");
  barEl = document.getElementById("sh-bar-fill");
  arcEl = document.getElementById("sh-arc");
  setText(document.getElementById("sh-city"), LOCATION.city);

  editBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setEditing(!editing);
  });

  doneBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setEditing(false);
  });

  resetBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    resetAdjust();
  });

  // tombol + / − : sekali tekan = 1 menit, ditahan = berulang cepat
  pageEl.addEventListener("pointerdown", (e) => {
    const btn = e.target.closest(".sh-step");
    if (!btn || !editing) return;
    e.stopPropagation();
    const key = btn.closest(".sh-col")?.dataset.k;
    const delta = Number(btn.dataset.d);
    if (!key || !delta) return;
    stopHold();
    nudge(key, delta);
    holdTimer = setTimeout(() => {
      repeatTimer = setInterval(() => nudge(key, delta), 80);
    }, 400);
  });

  document.addEventListener("pointerup", stopHold);
  document.addEventListener("pointercancel", stopHold);
  window.addEventListener("blur", stopHold);
  island?.addEventListener("mouseleave", stopHold);

  setInterval(() => {
    if (active && island?.classList.contains("expanded")) paint();
  }, 1000);

  // island menutup → keluar dari mode atur; island membuka → segarkan isi
  if (island) {
    new MutationObserver(() => {
      const expanded = island.classList.contains("expanded");
      if (!expanded && editing) setEditing(false);
      else if (expanded && active) paint();
    }).observe(island, { attributes: true, attributeFilter: ["class"] });
  }

  paint();
}

/** Dipanggil main.js saat halaman berganti. */
export function setPrayerActive(on) {
  active = on;
  if (!on) setEditing(false);
  else paint();
}
