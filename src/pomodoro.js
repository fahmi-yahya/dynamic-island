// pomodoro.js — halaman Pomodoro (25 - 5 - 25 - 5 - 25 - 5 - 25 - 15)
//
// Siklus 8 blok: 4 sesi fokus, masing-masing disusul istirahat (3× pendek, 1× panjang).
//  - Kiri   : Focus / Short / Long. Klik = lompat ke blok bertipe itu yang terdekat berikutnya.
//  - Tengah : timer besar + 4 penanda sesi fokus (bulat panjang = sesi sekarang, klik untuk lompat).
//  - Kanan  : play/jeda, ulangi blok ini, lewati ke blok berikutnya.
//  - Bel    : alarm keras 5× + pengingat di island saat blok berganti sendiri
//             (istirahat / fokus lagi). Bunyi bisa dimatikan; disimpan di localStorage "di.pomoSound".
// Menit fokus & jumlah sesi dikirim ke widget "Focus today" lewat widgets.js.

import { addFocusSeconds, addFocusSession } from "./widgets.js";

const BLOCKS = [
  { minutes: 25, type: "focus" },
  { minutes: 5, type: "break" },
  { minutes: 25, type: "focus" },
  { minutes: 5, type: "break" },
  { minutes: 25, type: "focus" },
  { minutes: 5, type: "break" },
  { minutes: 25, type: "focus" },
  { minutes: 15, type: "long-break" },
];

const MODE_OF = { focus: "focus", break: "short", "long-break": "long" };
const MODES = ["focus", "short", "long"];

const pageEl = document.getElementById("page-pomo");
const timeEl = document.getElementById("po-time");
const playBtn = document.getElementById("po-toggle");
const resetBtn = document.getElementById("po-reset");
const skipBtn = document.getElementById("po-skip");
const bellBtn = document.getElementById("po-bell");
const modeBtns = Array.from(document.querySelectorAll(".po-mode"));
const stepBtns = Array.from(document.querySelectorAll(".po-step"));

/* =================== STATE =================== */
let blockIndex = 0;
let remainingSec = BLOCKS[0].minutes * 60;
let timer = null;

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

let soundOn = load("di.pomoSound", true) === true; // bawaan: menyala

/* =================== BUNYI =================== */
let audio = null;

// AudioContext baru boleh jalan setelah ada klik, jadi disiapkan saat user menekan play / bel.
function prime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audio ||= new AC();
    if (audio.state === "suspended") audio.resume();
  } catch (_) {}
}

// Alarm: 5 pengulangan, tiap ulangan = 3 nada naik. Keras (gelombang segitiga, puncak ~0.8).
// Tingkat bunyi akhirnya tetap mengikuti volume Windows.
const ALARM_REPEATS = 5;
const ALARM_STEP = 1.0; // detik antar pengulangan
let alarmMaster = null;

function stopAlarm() {
  if (!alarmMaster || !audio) return;
  try {
    alarmMaster.gain.cancelScheduledValues(audio.currentTime);
    alarmMaster.gain.setValueAtTime(0, audio.currentTime);
    alarmMaster.disconnect();
  } catch (_) {}
  alarmMaster = null;
}

function alarm(repeats = ALARM_REPEATS) {
  try {
    prime();
    if (!audio) return;
    stopAlarm();
    const master = audio.createGain();
    master.gain.value = 1;
    master.connect(audio.destination);
    alarmMaster = master;

    const t0 = audio.currentTime + 0.03;
    for (let r = 0; r < repeats; r++) {
      [880, 1175, 1568].forEach((freq, i) => {
        const t = t0 + r * ALARM_STEP + i * 0.2;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = "triangle";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.8, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        osc.connect(gain).connect(master);
        osc.start(t);
        osc.stop(t + 0.3);
      });
    }
  } catch (_) {}
}

/* =================== PENGINGAT (overlay di island) =================== */
// main.js mendengar event "pomo-alert" supaya island melebar (dan keluar dari mode menciut)
// selama pengingat tampil, walaupun ada aplikasi lain di depan.
const islandEl = document.getElementById("island");
const ALERT_MS = 20000; // pengingat hilang sendiri setelah 20 detik
let alertEl = null;
let alertTimer = null;

const ALERT_ICONS = {
  focus:
    '<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>',
  rest: '<svg viewBox="0 0 24 24"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM16 10h2a2.5 2.5 0 0 1 0 5h-2M7 3v3M11 3v3"/></svg>',
};

function ensureAlert() {
  if (alertEl || !islandEl) return alertEl;
  alertEl = document.createElement("div");
  alertEl.className = "po-alert";
  alertEl.setAttribute("role", "alert");
  alertEl.innerHTML =
    '<span class="po-alert-ic"></span>' +
    '<span class="po-alert-txt"><b class="po-alert-title"></b><span class="po-alert-sub"></span></span>' +
    '<button class="po-alert-ok" type="button">Oke</button>';
  alertEl.addEventListener("click", (e) => {
    e.stopPropagation();
    dismissAlert();
  });
  islandEl.appendChild(alertEl);
  return alertEl;
}

function setAlertActive(active) {
  islandEl?.classList.toggle("po-alerting", active);
  window.dispatchEvent(new CustomEvent("pomo-alert", { detail: { active } }));
}

function showAlert(idx) {
  const el = ensureAlert();
  if (!el) return;
  const b = BLOCKS[idx];
  let kind = "focus";
  let title = "Waktunya fokus lagi";
  let sub = `Sesi ${Math.floor(idx / 2) + 1}/4 · ${b.minutes} menit`;
  if (b.type === "break") {
    kind = "short";
    title = "Waktunya istirahat";
    sub = `${b.minutes} menit · lepas dulu dari layar`;
  } else if (b.type === "long-break") {
    kind = "long";
    title = "Istirahat panjang";
    sub = `${b.minutes} menit · 4 sesi fokus selesai`;
  }
  el.className = `po-alert kind-${kind}`;
  el.querySelector(".po-alert-ic").innerHTML =
    ALERT_ICONS[kind === "focus" ? "focus" : "rest"];
  el.querySelector(".po-alert-title").textContent = title;
  el.querySelector(".po-alert-sub").textContent = sub;

  setAlertActive(true);
  clearTimeout(alertTimer);
  alertTimer = setTimeout(dismissAlert, ALERT_MS);
}

function dismissAlert() {
  clearTimeout(alertTimer);
  alertTimer = null;
  stopAlarm();
  if (islandEl?.classList.contains("po-alerting")) setAlertActive(false);
}

/* =================== TAMPILAN =================== */
const pad = (n) => String(n).padStart(2, "0");
const fmt = (sec) => `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;

function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function render() {
  const mode = MODE_OF[BLOCKS[blockIndex].type];
  const session = Math.floor(blockIndex / 2); // 0..3 = sesi fokus ke-berapa

  setText(timeEl, fmt(remainingSec));
  MODES.forEach((m) => pageEl?.classList.toggle(`po-mode-${m}`, m === mode));
  modeBtns.forEach((b) =>
    b.classList.toggle("active", b.dataset.mode === mode),
  );
  stepBtns.forEach((b, i) => {
    b.classList.toggle("done", i < session);
    b.classList.toggle("cur", i === session);
  });
  playBtn?.classList.toggle("running", Boolean(timer));
  playBtn?.setAttribute("aria-label", timer ? "Jeda" : "Mulai");
  bellBtn?.classList.toggle("on", soundOn);
  bellBtn?.setAttribute("aria-pressed", String(soundOn));
}

/* =================== LOGIKA TIMER =================== */
function stop() {
  clearInterval(timer);
  timer = null;
}

function selectBlock(idx) {
  dismissAlert();
  stop();
  blockIndex = ((idx % BLOCKS.length) + BLOCKS.length) % BLOCKS.length;
  remainingSec = BLOCKS[blockIndex].minutes * 60;
  render();
}

function advance(natural) {
  dismissAlert();
  blockIndex = (blockIndex + 1) % BLOCKS.length;
  remainingSec = BLOCKS[blockIndex].minutes * 60;
  if (natural) {
    showAlert(blockIndex); // pengingat selalu tampil
    if (soundOn) alarm(); // alarm 5× kalau bel menyala
  }
  render();
}

function tick() {
  const isFocus = BLOCKS[blockIndex].type === "focus";
  if (isFocus) addFocusSeconds(1); // untuk widget "Focus today"
  if (remainingSec > 1) {
    remainingSec -= 1;
    render();
  } else {
    if (isFocus) addFocusSession(); // sesi fokus selesai penuh (bukan di-skip)
    advance(true);
  }
}

function start() {
  if (timer) return;
  prime();
  timer = setInterval(tick, 1000);
  render();
}

function pause() {
  stop();
  render();
}

/** Lompat ke blok bertipe `mode` yang terdekat berikutnya; kalau sudah di mode itu, tidak berubah. */
function jumpToMode(mode) {
  if (MODE_OF[BLOCKS[blockIndex].type] === mode) return;
  for (let k = 1; k <= BLOCKS.length; k++) {
    const idx = (blockIndex + k) % BLOCKS.length;
    if (MODE_OF[BLOCKS[idx].type] === mode) {
      selectBlock(idx);
      return;
    }
  }
}

/* =================== EVENT =================== */
modeBtns.forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    jumpToMode(btn.dataset.mode);
  });
});

stepBtns.forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const s = Number(btn.dataset.s);
    if (Number.isInteger(s) && s >= 0 && s < 4) selectBlock(s * 2);
  });
});

playBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  dismissAlert();
  timer ? pause() : start();
});

resetBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  selectBlock(blockIndex); // ulangi blok ini dari awal, timer berhenti
});

skipBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  advance(false);
});

bellBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  soundOn = !soundOn;
  save("di.pomoSound", soundOn);
  if (soundOn)
    alarm(1); // contoh bunyi (1×) + membuka izin audio
  else stopAlarm();
  render();
});

// tooltip waktu selesai (dihitung saat kursor masuk supaya selalu segar)
timeEl?.addEventListener("mouseenter", () => {
  const end = new Date(Date.now() + remainingSec * 1000);
  const hm = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
  timeEl.title = `Blok ${blockIndex + 1}/${BLOCKS.length} · ${timer ? "selesai" : "kalau dimulai sekarang, selesai"} ${hm}`;
});

render();
