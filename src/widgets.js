// widgets.js — halaman Widget (slot Left / Right) untuk Dynamic Island
//
// Widget: This week, Next prayer, Water, Focus today, World clock,
//         Battery, Moon, Countdown, Weather.
// Pilihan slot Left/Right disimpan di localStorage (key "di.widgets").

import { LOCATION, prayerList, getPrayerTimes } from "./prayer.js";

/* =================== KONFIGURASI (ubah sesuai kebutuhan) =================== */
const CONFIG = {
  // Lokasi untuk Next prayer + Weather (Bondowoso; diatur di prayer.js).
  ...LOCATION,

  worldClock: [
    { city: "Tokyo", tz: "Asia/Tokyo", color: "#7c7cff" },
    { city: "London", tz: "Europe/London", color: "#ff9f0a" },
  ],

  // Tanggal 1 Ramadan 1448 H (perkiraan). Ganti kapan saja.
  countdown: {
    label: "Ramadan",
    date: "2027-02-08",
    spanDays: 354,
    estimated: true,
  },

  water: { goalMl: 1500, stepMl: 250 },
};

/* =================== UTIL =================== */
const pad = (n) => String(n).padStart(2, "0");
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtHM = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function fmtDur(sec) {
  const m = Math.max(0, Math.round(sec / 60));
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} m` : `${m} m`;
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

/** Simpan hanya `keep` hari terakhir (key berformat YYYY-MM-DD). */
function prune(obj, keep = 14) {
  const keys = Object.keys(obj).sort();
  keys.slice(0, Math.max(0, keys.length - keep)).forEach((k) => delete obj[k]);
  return obj;
}

/* =================== STATE =================== */
const ORDER = [
  "week",
  "prayer",
  "water",
  "focus",
  "world",
  "battery",
  "moon",
  "countdown",
  "weather",
];

let slots = load("di.widgets", { left: "week", right: "prayer" });
if (!ORDER.includes(slots.left)) slots.left = "week";
if (!ORDER.includes(slots.right) || slots.right === slots.left) {
  slots.right = ORDER.find((id) => id !== slots.left);
}

let water = prune(load("di.water", {}));
let focus = prune(load("di.focus", {}));
let weather = load("di.weather", null);
let bat = null;

/* =================== 1. THIS WEEK =================== */
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 86400000 + 1) / 7);
}

function renderWeek() {
  const now = new Date();
  const dow = (now.getDay() + 6) % 7; // 0 = Senin
  const letters = ["M", "T", "W", "T", "F", "S", "S"];
  let cells = "";
  for (let i = 0; i < 7; i++) {
    const d = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - dow + i,
    );
    cells += `<div class="wk-day${i === dow ? " today" : ""}"><i>${letters[i]}</i><span>${d.getDate()}</span></div>`;
  }
  const left = 6 - dow;
  const sub =
    left === 0
      ? "Last day of the week"
      : `${left} day${left > 1 ? "s" : ""} left`;
  return `<div class="wg">
    <div class="wg-title">This week</div>
    <div class="wk-days">${cells}</div>
    <div class="wk-foot">Week ${isoWeek(now)}</div>
    <div class="wk-sub">${sub}</div>
  </div>`;
}

/* =================== 2. NEXT PRAYER (jadwal dari prayer.js) =================== */
// Waktu sholat Bondowoso + koreksi menit diatur di prayer.js (halaman Sholat);
// widget ini hanya membaca prayerList(), jadi otomatis ikut kalau waktunya digeser.

// Busur sama dengan halaman Prayer: sumbu-x = waktu dari Subuh sampai Isya,
// titik = lima waktu sholat, matahari = posisi sekarang (ditahan di ujung bila di luar Subuh–Isya).
const PA = { x0: 7, x1: 62, base: 36, amp: 26 };

function fmtIn(sec) {
  const m = Math.max(0, Math.ceil(sec / 60));
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

// `sfx` membuat id gradient unik: widget yang sama bisa tampil di papan dan di pemilih sekaligus.
function renderPrayer(sfx = "") {
  const now = new Date();
  const list = prayerList(now);
  const i = list.findIndex((p) => p.at > now);
  if (i < 1)
    return `<div class="wg"><div class="wg-title">Next prayer</div></div>`;
  const next = list[i];

  const today = getPrayerTimes(now);
  const span = today.isha - today.fajr;
  const frac = (d) => (span > 0 ? clamp((d - today.fajr) / span, 0, 1) : 0);
  const pt = (u) => [
    PA.x0 + (PA.x1 - PA.x0) * u,
    PA.base - PA.amp * Math.sin(Math.PI * u),
  ];

  let line = "";
  for (let k = 0; k <= 40; k++) {
    const [x, y] = pt(k / 40);
    line += `${k ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  const dots = ["fajr", "dhuhr", "asr", "maghrib", "isha"]
    .map((key) => {
      const [x, y] = pt(frac(today[key]));
      const isNext = key === next.key && next.off === 0;
      return isNext
        ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2" fill="#fff" stroke="#4da3ff" stroke-width="1"/>`
        : `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.6" fill="#c4c6ff"/>`;
    })
    .join("");
  const [sx, sy] = pt(frac(now));
  const id = `wgp${sfx}`;

  return `<div class="wg">
    <div class="wg-title">Next prayer</div>
    <div class="pr-name">${next.name}</div>
    <div class="pr-time">${fmtHM(next.at)}</div>
    <div class="pr-in">in ${fmtIn((next.at - now) / 1000)}</div>
    <div class="pr-city">${next.off > 0 ? "Tomorrow, " : ""}${CONFIG.city}</div>
    <svg class="pr-arc" viewBox="0 0 72 44">
      <defs>
        <linearGradient id="${id}-l" gradientUnits="userSpaceOnUse" x1="${PA.x0}" y1="0" x2="${PA.x1}" y2="0">
          <stop offset="0" stop-color="#1e9bff"/><stop offset=".55" stop-color="#4f7bff"/><stop offset="1" stop-color="#9a5cf0"/>
        </linearGradient>
        <linearGradient id="${id}-a" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#1f78e4" stop-opacity=".45"/><stop offset="1" stop-color="#1f78e4" stop-opacity="0"/>
        </linearGradient>
        <radialGradient id="${id}-s">
          <stop offset="0" stop-color="#ffe9a8" stop-opacity=".95"/><stop offset=".45" stop-color="#ffb23e" stop-opacity=".5"/><stop offset="1" stop-color="#ff8a00" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <path d="${line}L${PA.x1} ${PA.base}L${PA.x0} ${PA.base}Z" fill="url(#${id}-a)"/>
      <path d="${line}" fill="none" stroke="url(#${id}-l)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
      ${dots}
      <circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="9" fill="url(#${id}-s)"/>
      <circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="3.3" fill="#fff6dc"/>
    </svg>
  </div>`;
}

/* =================== 3. WATER =================== */
const fmtMl = (ml) =>
  ml >= 1000 ? `${+(ml / 1000).toFixed(2)} L` : `${ml} ml`;

function addWater(delta) {
  const k = dayKey();
  water[k] = Math.max(0, (water[k] || 0) + delta);
  save("di.water", prune(water));
}

function renderWater() {
  const { goalMl, stepMl } = CONFIG.water;
  const ml = water[dayKey()] || 0;
  const f = clamp(ml / goalMl, 0, 1);

  // Gelas: sisi atas y=3 (x 4..24), dasar y=33 (x 6.6..21.4)
  const yTop = 33 - f * 30;
  const xl = 4 + (2.6 * (yTop - 3)) / 30;
  const xr = 24 - (2.6 * (yTop - 3)) / 30;
  const waterPoly =
    f > 0
      ? `<polygon class="wt-glass-water" points="${xl.toFixed(2)},${yTop.toFixed(2)} ${xr.toFixed(2)},${yTop.toFixed(2)} 21.4,33 6.6,33"/>`
      : "";

  const total = Math.round(goalMl / stepMl);
  const filled = Math.floor(ml / stepMl);
  let dots = "";
  for (let i = 0; i < total; i++)
    dots += `<i${i < filled ? ' class="on"' : ""}></i>`;

  return `<div class="wg">
    <div class="wg-title">Water</div>
    <button class="wt-minus" type="button" data-act="water-sub" title="-${stepMl} ml">−</button>
    <div class="wt-row">
      <button class="wt-glass" type="button" data-act="water-add" title="+${stepMl} ml">
        <svg viewBox="0 0 28 36">${waterPoly}<path class="wt-glass-line" d="M4 3h20l-2.6 30H6.6z"/></svg>
      </button>
      <div class="wt-info"><b>${fmtMl(ml)}</b><span>of ${fmtMl(goalMl)} today</span></div>
    </div>
    <div class="wt-dots">${dots}</div>
  </div>`;
}

/* =================== 4. FOCUS TODAY (diisi dari Pomodoro) =================== */
export function addFocusSeconds(sec) {
  const k = dayKey();
  const e = focus[k] || (focus[k] = { sec: 0, sessions: 0 });
  e.sec += sec;
  save("di.focus", prune(focus));
}

export function addFocusSession() {
  const k = dayKey();
  const e = focus[k] || (focus[k] = { sec: 0, sessions: 0 });
  e.sessions += 1;
  save("di.focus", prune(focus));
}

function renderFocus() {
  const today = focus[dayKey()] || { sec: 0, sessions: 0 };
  const mins = Math.floor(today.sec / 60);
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    week.push(focus[dayKey(d)]?.sec || 0);
  }
  const max = Math.max(1500, ...week);
  const bars = week
    .map(
      (s, i) =>
        `<i${i === 6 ? ' class="today"' : ""} style="height:${Math.max(3, Math.round((s / max) * 36))}px"></i>`,
    )
    .join("");
  const big =
    mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} m` : `${mins} min`;
  const n = today.sessions;
  return `<div class="wg">
    <div class="wg-title">Focus today</div>
    <div class="fc-row">
      <div class="fc-main"><b>${big}</b><span>${n} session${n === 1 ? "" : "s"}</span></div>
      <div class="fc-bars">${bars}</div>
    </div>
    <div class="fc-sub">Last 7 days</div>
  </div>`;
}

/* =================== 5. WORLD CLOCK =================== */
function zoneOffsetMin(tz, d) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(d);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(
    +p.year,
    +p.month - 1,
    +p.day,
    +p.hour,
    +p.minute,
    +p.second,
  );
  return Math.round((asUtc - (d.getTime() - d.getMilliseconds())) / 60000);
}

function fmtOffset(diffMin) {
  if (!diffMin) return "Same time";
  const a = Math.abs(diffMin);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `${diffMin > 0 ? "+" : "−"}${h}${m ? `:${pad(m)}` : ""} h`;
}

function renderWorld() {
  const now = new Date();
  const localOff = -now.getTimezoneOffset();
  const rows = CONFIG.worldClock
    .map(({ city, tz, color }) => {
      const time = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(now);
      return `<div class="wc-row">
        <i class="wc-dot" style="background:${color}"></i>
        <span class="wc-city">${city}<small>${fmtOffset(zoneOffsetMin(tz, now) - localOff)}</small></span>
        <b class="wc-time">${time}</b>
      </div>`;
    })
    .join("");
  return `<div class="wg"><div class="wg-title">World clock</div>${rows}</div>`;
}

/* =================== 6. BATTERY =================== */
export function setBattery(b) {
  bat = b;
}

const RING_C = 2 * Math.PI * 15;

function renderBattery() {
  if (!bat) return `<div class="wg"><div class="wg-title">Battery</div></div>`;
  const pct = clamp(Math.round(bat.level * 100), 0, 100);
  let status;
  let detail;
  if (bat.charging) {
    status = pct >= 100 ? "Fully charged" : "Charging";
    detail =
      pct < 100 && Number.isFinite(bat.chargingTime) && bat.chargingTime > 0
        ? `Full in ${fmtDur(bat.chargingTime)}`
        : "";
  } else {
    status = "On battery";
    detail = Number.isFinite(bat.dischargingTime)
      ? `${fmtDur(bat.dischargingTime)} left`
      : "Calculating…";
  }
  const bolt = bat.charging
    ? `<svg class="bt-bolt" viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>`
    : "";
  return `<div class="wg">
    <div class="wg-title">Battery</div>
    <div class="bt-row">
      <div class="bt-ring">
        <svg class="bt-svg" viewBox="0 0 38 38">
          <circle class="bt-track" cx="19" cy="19" r="15"/>
          <circle class="bt-fill" cx="19" cy="19" r="15" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${(RING_C * (1 - pct / 100)).toFixed(2)}"/>
        </svg>${bolt}
      </div>
      <div>
        <div class="bt-pct">${pct}%</div>
        <div class="bt-line">${status}</div>
        <div class="bt-line">${detail}</div>
      </div>
    </div>
  </div>`;
}

/* =================== 7. MOON (hitung offline) =================== */
const SYNODIC = 29.530588853;
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
const PHASE_NAMES = [
  "New Moon",
  "Waxing Crescent",
  "First Quarter",
  "Waxing Gibbous",
  "Full Moon",
  "Waning Gibbous",
  "Last Quarter",
  "Waning Crescent",
];

function moonInfo(date) {
  const age =
    ((((date.getTime() - KNOWN_NEW_MOON) / 86400000) % SYNODIC) + SYNODIC) %
    SYNODIC;
  const phase = age / SYNODIC;
  return {
    phase,
    illum: (1 - Math.cos(2 * Math.PI * phase)) / 2,
    name: PHASE_NAMES[Math.floor(phase * 8 + 0.5) % 8],
    daysToFull: (SYNODIC / 2 - age + SYNODIC) % SYNODIC,
  };
}

function moonArt(phase) {
  const r = 16;
  const waxing = phase < 0.5;
  const k = Math.cos(2 * Math.PI * (waxing ? phase : 1 - phase));
  const rx = (Math.abs(k) * r).toFixed(2);
  const d = `M20 ${20 - r}A${r} ${r} 0 0 1 20 ${20 + r}A${rx} ${r} 0 0 ${k > 0 ? 0 : 1} 20 ${20 - r}Z`;
  const flip = waxing ? "" : ' transform="translate(40 0) scale(-1 1)"';
  return `<svg class="mn-art" viewBox="0 0 40 40"><circle class="mn-dark" cx="20" cy="20" r="${r}"/><path class="mn-lit" d="${d}"${flip}/></svg>`;
}

function renderMoon() {
  const m = moonInfo(new Date());
  const dd = Math.round(m.daysToFull);
  const next =
    dd === 0 ? "Full moon today" : `Full moon in ${dd} day${dd > 1 ? "s" : ""}`;
  return `<div class="wg">
    <div class="wg-title">Moon</div>
    <div class="mn-row">
      ${moonArt(m.phase)}
      <div>
        <div class="mn-name">${m.name}</div>
        <div class="mn-line">${Math.round(m.illum * 100)}% lit</div>
        <div class="mn-line">${next}</div>
      </div>
    </div>
  </div>`;
}

/* =================== 8. COUNTDOWN =================== */
function renderCountdown() {
  const { label, date, spanDays, estimated } = CONFIG.countdown;
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(y, m - 1, d);
  const t = new Date();
  const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  const days = Math.round((target - today) / 86400000);
  const pct = clamp(1 - days / spanDays, 0, 1) * 100;

  let main;
  if (days > 0)
    main = `<b>${days}</b><span>${days === 1 ? "day" : "days"}<br>to ${label}</span>`;
  else if (days === 0) main = `<b>Today</b><span>${label}</span>`;
  else
    main = `<b>${-days}</b><span>${-days === 1 ? "day" : "days"}<br>since ${label}</span>`;

  const dateText = target.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `<div class="wg">
    <div class="wg-title">Countdown</div>
    <div class="cd-main">${main}</div>
    <div class="cd-bar"><i style="width:${pct.toFixed(1)}%"></i></div>
    <div class="cd-sub">${estimated ? "Est. " : ""}${dateText}</div>
  </div>`;
}

/* =================== 9. WEATHER (Open-Meteo, tanpa API key) =================== */
let weatherBusy = false;
let weatherTried = 0;

function ensureWeather() {
  const now = Date.now();
  if (weatherBusy) return;
  if (weather && now - weather.at < 15 * 60 * 1000) return;
  if (now - weatherTried < 60 * 1000) return;
  weatherTried = now;
  weatherBusy = true;

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${CONFIG.lat}&longitude=${CONFIG.lon}` +
    `&current=temperature_2m,weather_code,is_day` +
    `&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;

  const opts =
    typeof AbortSignal?.timeout === "function"
      ? { signal: AbortSignal.timeout(8000) }
      : {};
  fetch(url, opts)
    .then((r) =>
      r.ok ? r.json() : Promise.reject(new Error(String(r.status))),
    )
    .then((j) => {
      weather = {
        at: Date.now(),
        temp: j.current.temperature_2m,
        code: j.current.weather_code,
        isDay: j.current.is_day === 1,
        hi: j.daily.temperature_2m_max[0],
        lo: j.daily.temperature_2m_min[0],
      };
      save("di.weather", weather);
    })
    .catch(() => {})
    .finally(() => {
      weatherBusy = false;
      if (editing) renderPicker();
      else renderBoard();
    });
}

const CLOUD = (fill = "#e5e5ea") =>
  `<g fill="${fill}"><circle cx="7.5" cy="15.5" r="4"/><circle cx="13" cy="12" r="5.5"/><circle cx="18" cy="16" r="3.5"/><rect x="7.5" y="15.5" width="10.5" height="4"/></g>`;
const SUN =
  `<circle cx="12" cy="12" r="4.6" fill="#ffd60a"/><g stroke="#ffd60a" stroke-width="1.8" stroke-linecap="round">` +
  `<path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/></g>`;
const MOON = `<path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.6 6.6 0 0 0 10.7 10.7z" fill="#e5e5ea"/>`;

function wxIcon(code, isDay) {
  const body = isDay ? SUN : MOON;
  let inner;
  if (code === 0) inner = body;
  else if (code <= 2)
    inner = `<g transform="translate(0 -1) scale(.62)">${body}</g><g transform="translate(2 1)">${CLOUD()}</g>`;
  else if (code === 3) inner = CLOUD("#c7c7cc");
  else if (code === 45 || code === 48)
    inner = `<g transform="translate(0 -2)">${CLOUD("#c7c7cc")}</g><path d="M5 20.5h14M8 23h8" stroke="#aeaeb2" stroke-width="1.6" stroke-linecap="round"/>`;
  else if ((code >= 71 && code <= 77) || code === 85 || code === 86)
    inner = `<g transform="translate(0 -3)">${CLOUD("#d1d1d6")}</g><g fill="#fff"><circle cx="8" cy="20" r="1.3"/><circle cx="12.5" cy="22" r="1.3"/><circle cx="17" cy="20" r="1.3"/></g>`;
  else if (code >= 95)
    inner = `<g transform="translate(0 -4)">${CLOUD("#aeaeb2")}</g><path d="M13 14 9.5 19h2.8L11 23l4.5-6h-2.8z" fill="#ffd60a"/>`;
  else
    inner = `<g transform="translate(0 -3)">${CLOUD("#c7c7cc")}</g><path d="M8 18.5 7 22M12.5 18.5 11.5 22M17 18.5 16 22" stroke="#64b5ff" stroke-width="1.6" stroke-linecap="round"/>`;
  return `<svg class="wx-ic" viewBox="0 0 24 24">${inner}</svg>`;
}

function wxText(code) {
  if (code === 0) return "Clear";
  if (code === 1) return "Mostly clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Showers";
  if (code === 85 || code === 86) return "Snow showers";
  if (code >= 95) return "Thunderstorm";
  return "—";
}

function renderWeather() {
  ensureWeather();
  const now = new Date();
  const h = now.getHours();
  const isDay = weather ? weather.isDay : h >= 6 && h < 18;
  const date = now.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" });
  const icon = wxIcon(weather ? weather.code : 0, isDay);
  const cond = weather
    ? wxText(weather.code)
    : weatherBusy
      ? "Updating…"
      : "Offline";
  const temp = weather ? `${Math.round(weather.temp)}°` : "–°";
  const hl = weather
    ? `H ${Math.round(weather.hi)}°<br>L ${Math.round(weather.lo)}°`
    : "";
  return `<div class="wg ${isDay ? "wx-day" : "wx-night"}">
    <div class="wx-top"><span>${date}</span>${icon}</div>
    <div class="wx-day-name">${weekday}</div>
    <div class="wx-cond">${cond}</div>
    <div class="wx-bottom"><span class="wx-temp">${temp}</span><span class="wx-hl">${hl}</span></div>
  </div>`;
}

/* =================== REGISTRY =================== */
const WIDGETS = {
  week: { name: "This week", render: renderWeek },
  prayer: { name: "Next prayer", render: renderPrayer },
  water: { name: "Water", render: renderWater },
  focus: { name: "Focus today", render: renderFocus },
  world: { name: "World clock", render: renderWorld },
  battery: { name: "Battery", render: renderBattery },
  moon: { name: "Moon", render: renderMoon },
  countdown: { name: "Countdown", render: renderCountdown },
  weather: { name: "Weather", render: renderWeather },
};

/* =================== UI: BOARD + PEMILIH =================== */
const island = document.getElementById("island");
const pageEl = document.getElementById("page-widgets");
const boardEl = document.getElementById("wg-board");
const pickerEl = document.getElementById("wg-picker");
const gridEl = document.getElementById("wg-grid");
const editBtn = document.getElementById("wg-edit");
const tabEls = Array.from(document.querySelectorAll(".wg-tab"));
const slotEls = {
  left: document.getElementById("wg-left"),
  right: document.getElementById("wg-right"),
};

let active = false;
let editing = false;
let pickSide = "left";
const lastHtml = { left: "", right: "" };

function renderBoard() {
  if (!active || editing || !island?.classList.contains("expanded")) return;
  for (const side of ["left", "right"]) {
    const html = WIDGETS[slots[side]].render();
    if (html !== lastHtml[side]) {
      slotEls[side].innerHTML = html;
      lastHtml[side] = html;
    }
  }
}

function renderPicker() {
  if (!gridEl) return;
  gridEl.innerHTML = ORDER.map((id) => {
    const badge = slots.left === id ? "L" : slots.right === id ? "R" : "";
    return `<div class="wg-tile${slots[pickSide] === id ? " sel" : ""}" data-id="${id}" role="button">
      <div class="wg-thumb"><div class="wg-card">${WIDGETS[id].render("-t")}</div>${badge ? `<span class="wg-badge">${badge}</span>` : ""}</div>
      <div class="wg-tile-name">${WIDGETS[id].name}</div>
    </div>`;
  }).join("");
}

function syncTabs() {
  tabEls.forEach((t) =>
    t.classList.toggle("active", t.dataset.side === pickSide),
  );
}

function setEditing(on) {
  if (editing === on) return;
  editing = on;
  pageEl?.classList.toggle("editing", on);
  island?.classList.toggle("wg-editing", on);
  if (on) {
    pickSide = "left";
    syncTabs();
    renderPicker();
  } else {
    lastHtml.left = "";
    lastHtml.right = "";
    renderBoard();
  }
}

function assign(id) {
  if (!WIDGETS[id]) return;
  const other = pickSide === "left" ? "right" : "left";
  if (slots[other] === id) slots[other] = slots[pickSide]; // tukar, jangan dobel
  slots[pickSide] = id;
  save("di.widgets", slots);
  renderPicker();
}

boardEl?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  e.stopPropagation();
  const step = CONFIG.water.stepMl;
  if (btn.dataset.act === "water-add") addWater(step);
  else if (btn.dataset.act === "water-sub") addWater(-step);
  else return;
  renderBoard();
});

editBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  setEditing(true);
});

pickerEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  const tab = e.target.closest(".wg-tab");
  if (tab) {
    pickSide = tab.dataset.side;
    syncTabs();
    renderPicker();
    return;
  }
  if (e.target.closest("#wg-done")) {
    setEditing(false);
    return;
  }
  const tile = e.target.closest(".wg-tile");
  if (tile) assign(tile.dataset.id);
});

/** Dipanggil main.js saat halaman berganti. */
export function setWidgetsActive(on) {
  active = on;
  if (!on) setEditing(false);
  else renderBoard();
}

// island menutup → keluar dari mode pilih; island membuka → segarkan isi
if (island) {
  new MutationObserver(() => {
    const expanded = island.classList.contains("expanded");
    if (!expanded && editing) setEditing(false);
    else if (expanded) renderBoard();
  }).observe(island, { attributes: true, attributeFilter: ["class"] });
}

setInterval(renderBoard, 1000);
