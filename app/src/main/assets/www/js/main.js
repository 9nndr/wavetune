import { store } from "./store.js";
import { WaveDspEngine, ISO_BANDS, EQ_PRESETS } from "./dsp.js";
import { AUTOEQ_PROFILES, searchPodcasts, parsePlaylistCsv, checkLatestRelease, fetchSponsorSegments, testSubsonicServer } from "./addons.js";
import {
  nativeAvailable, searchYouTube, resolveStream, downloadTrack as nativeDownload,
  makeRingtone, capabilities, appVersion, lastCrash, copyText, openUrl, setAtHome,
} from "./native.js";

// Two players: local files run through the Web Audio graph (equaliser, spatial, visualiser),
// remote streams play on the plain element so a server without CORS headers still plays.
const elDsp = document.getElementById("audio-dsp");
const elPlain = document.getElementById("audio-el");
const dsp = new WaveDspEngine(elDsp);
let audio = elDsp;
const noCorsHosts = new Set();

function useElement(el) {
  if (audio === el) return;
  try { audio.pause(); } catch (_) {}
  audio = el;
}

function isLocalUrl(url = "") {
  return url.startsWith("blob:") || url.startsWith("file:") || url.startsWith("data:");
}

let db = store.load();
let view = "home";
let npSideMode = "lyrics"; // lyrics | queue | dsp
let queue = db.tracks.map((t) => t.id);
let currentIndex = 0;
let shuffle = false;
let repeat = "all"; // off | all | one
let sleepEndTs = null;
let sleepTimer = null;
let radioResults = [];
let podcastResults = [];
let vizRaf = null;
let searchSource = "youtube";
let ytResults = [];
let ytState = { status: "idle", message: "" };
let podcastEpisodes = [];
let lastQuery = "";
const resultCache = new Map();
let sbSegments = [];
let sbVideoId = "";

const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtTime = (sec) => {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

function toast(msg) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  // رسالة واحدة في كل مرة: الرسائل المتراكمة كانت تغطي الصفحة
  root.querySelectorAll(".toast").forEach((t) => t.remove());
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}

function getTrack(id) {
  return db.tracks.find((t) => t.id === id) || resultCache.get(id) || radioResults.find((t) => t.id === id) || null;
}

function remember(tracks) {
  tracks.forEach((t) => resultCache.set(t.id, t));
  return tracks;
}

function currentTrack() {
  return getTrack(queue[currentIndex]) || db.tracks[0] || null;
}

function parseLrc(lrc = "") {
  const lines = [];
  for (const row of lrc.split("\n")) {
    const m = row.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (m) lines.push({ time: Number(m[1]) * 60 + Number(m[2]), text: m[3] });
    else if (row.trim()) lines.push({ time: 0, text: row.trim() });
  }
  return lines;
}

function applyTheme() {
  document.documentElement.setAttribute("data-theme", db.kv.theme || "dark");
  const accent = db.kv.accent || "#8b5cf6";
  document.documentElement.style.setProperty("--accent", accent);
  document.documentElement.style.setProperty("--accent-soft", `${accent}2d`);
  const lang = db.kv.lang || "ar";
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
}

function saveDb() {
  store.save(db);
}

function syncPlayerUi() {
  const tr = currentTrack();
  if (!tr) return;
  const liked = db.likes.includes(tr.id);
  const letter = (tr.title[0] || "W").toUpperCase();

  document.getElementById("mini-cover").textContent = letter;
  document.getElementById("mini-title").textContent = tr.title;
  document.getElementById("mini-artist").textContent = tr.artist;
  document.getElementById("mini-like").innerHTML = ico(liked ? "heart-fill" : "heart");
  document.getElementById("mini-play").innerHTML = ico(audio.paused ? "play" : "pause");

  document.getElementById("np-cover").textContent = letter;
  document.getElementById("np-title").textContent = tr.title;
  document.getElementById("np-artist").textContent = tr.artist;
  document.getElementById("np-source").textContent = SOURCE_LABEL[tr.source] || "محلي";
  document.getElementById("np-like").innerHTML = ico(liked ? "heart-fill" : "heart");
  document.getElementById("np-play").innerHTML = ico(audio.paused ? "play" : "pause");
  document.getElementById("np-shuffle").classList.toggle("active", shuffle);
  document.getElementById("np-repeat").classList.toggle("active", repeat !== "off");
  document.getElementById("np-repeat").innerHTML = ico("repeat") + (repeat === "one" ? "1" : "");
  refreshDspLock();
}

function isExplicitTrack(tr) {
  return /explicit|صريح|\(\s*e\s*\)/i.test(`${tr.title || ""} ${tr.album || ""}`);
}

function hideExplicitOn() {
  return db.kv.hideExplicit === "true";
}

function lbPlayingNow(tr) {
  const token = (db.kv.listenbrainz || "").trim();
  if (!token || !tr) return;
  const payload = {
    listen_type: "playing_now",
    payload: [{
      track_metadata: {
        artist_name: tr.artist || "غير معروف",
        track_name: tr.title || "مقطع",
        release_name: tr.album || "",
        additional_info: { submission_client: "WaveTune", media_player: "WaveTune Android" },
      },
    }],
  };
  fetch("https://api.listenbrainz.org/1/submit-listens", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Token ${token}` },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

function videoIdFromUrl(url = "") {
  const m = String(url).match(/(?:v=|youtu\.be\/|\/shorts\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : "";
}

async function startPlayback(url) {
  if (isLocalUrl(url)) {
    useElement(elDsp);
    dsp.ensureInit();
    elDsp.src = url;
    try { await elDsp.play(); return true; } catch (_) { return false; }
  }
  let host = "";
  try { host = new URL(url).host; } catch (_) {}
  if (!noCorsHosts.has(host)) {
    useElement(elDsp);
    dsp.ensureInit();
    elDsp.src = url;
    try {
      await Promise.race([
        elDsp.play(),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 4000)),
      ]);
      return true;
    } catch (_) {
      noCorsHosts.add(host);
      try { elDsp.removeAttribute("src"); elDsp.load(); } catch (_) {}
    }
  }
  useElement(elPlain);
  elPlain.src = url;
  try { await elPlain.play(); return true; } catch (_) { return false; }
}

async function resolveTrack(tr) {
  if (!nativeAvailable()) {
    toast("التشغيل من يوتيوب يعمل داخل تطبيق أندرويد فقط");
    return false;
  }
  try {
    if (!tr.pageUrl && tr.query) {
      toast("جاري البحث عن المقطع…");
      const found = await searchYouTube(tr.query);
      if (!found.ok) {
        toast(found.empty ? "لم أجد هذا المقطع على يوتيوب" : "تعذّر البحث على يوتيوب");
        return false;
      }
      const first = found.items[0];
      tr.pageUrl = first.url;
      tr.videoId = videoIdFromUrl(first.url);
      if (!tr.title || tr.title === tr.query) tr.title = first.title;
    }
    toast("جاري تجهيز الصوت…");
    const res = await resolveStream(tr.pageUrl || tr.url);
    if (!res.ok) {
      toast(`تعذّر استخراج الصوت (${res.error || "خطأ"})`);
      return false;
    }
    tr.url = res.url;
    tr.needsResolve = false;
    if (!tr.duration && res.duration) tr.duration = Number(res.duration);
    saveDb();
    return true;
  } catch (_) {
    toast("انتهت مهلة الاستخراج — جرّب مقطعًا آخر");
    return false;
  }
}

async function downloadCurrent(id) {
  const tr = getTrack(id) || currentTrack();
  if (!tr) return;
  if (!nativeAvailable()) {
    toast("التنزيل يعمل داخل تطبيق أندرويد فقط");
    return;
  }
  if (!tr.url) {
    const ok = await resolveTrack(tr);
    if (!ok) return;
  }
  toast("بدأ التنزيل…");
  try {
    const res = await nativeDownload(tr.url, tr.title);
    if (!res.ok) {
      toast(`تعذّر بدء التنزيل (${res.error || "خطأ"})`);
      return;
    }
    const offId = `off-${Date.now()}`;
    const off = {
      id: offId, title: tr.title, artist: tr.artist, album: "تنزيلات",
      url: `file://${res.path}`, source: "local", offline: true, pending: true,
      duration: tr.duration || 0, lrc: "",
    };
    db.tracks.unshift(off);
    resultCache.set(offId, off);
    saveDb();
    renderView();
    toast("بدأ التنزيل — النسخة المحلية ظهرت في المكتبة");
  } catch (_) {
    toast("تعذّر بدء التنزيل");
  }
}

function setupSponsorSkip(tr) {
  sbSegments = [];
  sbVideoId = tr.videoId || videoIdFromUrl(tr.pageUrl || "");
  if (db.kv.sponsorBlock !== "true" || !sbVideoId) return;
  fetchSponsorSegments(sbVideoId).then((segs) => { sbSegments = segs || []; }).catch(() => {});
}

async function playTrack(trackOrId, addToHistory = true) {
  const tr = typeof trackOrId === "string" ? getTrack(trackOrId) : trackOrId;
  if (!tr) return;
  if (!db.tracks.some((t) => t.id === tr.id)) {
    db.tracks.unshift(tr);
  }
  const qIdx = queue.indexOf(tr.id);
  if (qIdx >= 0) currentIndex = qIdx;
  else {
    queue.push(tr.id);
    currentIndex = queue.length - 1;
  }

  if (tr.needsResolve && !tr.url) {
    const ok = await resolveTrack(tr);
    if (!ok) return;
  }
  if (!tr.url) {
    toast("هذا المقطع بلا رابط صوت — ابحث عنه في يوتيوب لتشغيل نسخة تعمل");
    return;
  }

  const started = await startPlayback(tr.url);
  if (started && audio === elDsp) dsp.fadeTo(loudnessGain(), 250);
  if (!started) {
    if (tr.pending) toast("النسخة المنزّلة لم تكتمل بعد — جرّب بعد قليل");
    else toast("تعذّر تشغيل هذا المصدر");
  } else if (tr.pending) {
    tr.pending = false;
    saveDb();
  }
  setupSponsorSkip(tr);
  updateHomeFlag();
  if (started) lbPlayingNow(tr);

  if (addToHistory) {
    db.history.unshift({ id: tr.id, title: tr.title, artist: tr.artist, source: tr.source, ts: Date.now() });
    db.history = db.history.slice(0, 200);
    db.stats.plays = (db.stats.plays || 0) + 1;
    db.stats.byTrack[tr.id] = (db.stats.byTrack[tr.id] || 0) + 1;
    saveDb();
  }
  syncPlayerUi();
  renderNpSide();
  startVisualizer();
}

function togglePlay() {
  if (!audio.src) return playTrack(currentTrack());
  dsp.ensureInit();
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
  syncPlayerUi();
}

function nextTrack() {
  if (!queue.length) return;
  if (shuffle && queue.length > 1) {
    let next = currentIndex;
    while (next === currentIndex) next = Math.floor(Math.random() * queue.length);
    currentIndex = next;
  } else {
    currentIndex = (currentIndex + 1) % queue.length;
  }
  const xfSec = Number(db.kv.crossfade || 0);
  if (xfSec > 0 && !audio.paused) {
    const ms = Math.min(xfSec, 6) * 250;
    dsp.fadeTo(0.05, ms);
    setTimeout(() => {
      playTrack(queue[currentIndex]).then(() => dsp.fadeTo(loudnessGain(), ms));
    }, ms);
  } else {
    playTrack(queue[currentIndex]);
  }
}

function prevTrack() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (!queue.length) return;
  currentIndex = (currentIndex - 1 + queue.length) % queue.length;
  playTrack(queue[currentIndex]);
}

function toggleLike(id) {
  if (!id) return;
  if (db.likes.includes(id)) db.likes = db.likes.filter((x) => x !== id);
  else db.likes.unshift(id);
  saveDb();
  syncPlayerUi();
  if (view === "library") renderView();
}

function startVisualizer() {
  if (vizRaf) cancelAnimationFrame(vizRaf);
  const canvas = document.getElementById("visualizer");
  const loop = () => {
    if (!audio.paused) dsp.drawVisualizer(canvas);
    vizRaf = requestAnimationFrame(loop);
  };
  loop();
}

function openModal(title, html, onMount) {
  document.getElementById("modal-title").textContent = title;
  const body = document.getElementById("modal-body");
  body.innerHTML = html;
  document.getElementById("modal-root").classList.remove("hidden");
  onMount?.(body);
}

function openSignalPath() {
  const r = dsp.signalPathReport();
  openModal("مسار الصوت", `
    <div class="setting-row"><span>معدل العينة</span><b>${esc(r.sampleRate)}</b></div>
    <div class="setting-row"><span>حالة المحرك</span><b>${({ running: "يعمل", playing: "يعمل", idle: "متوقف", paused: "متوقف", stopped: "متوقف" })[r.state] || "متوقف"}</b></div>
    <div class="setting-row"><span>وضع المعادل</span><b>${PRESET_LABEL[r.eqPreset] || esc(r.eqPreset)} (${r.bandsActive} نشط)</b></div>
    <div class="setting-row"><span>الوضع المكاني</span><b>${({ off: "عادي", "8d": "دوران ثماني الأبعاد", "3d": "مجسّم ثلاثي الأبعاد" })[r.spatial] || esc(r.spatial)}</b></div>
    <div class="setting-row"><span>السرعة والتأثير</span><b>${({ normal: "عادي", slowed: "مبطّأ + صدى", nightcore: "سريع ×1.25" })[r.remix] || esc(r.remix)} (${esc(r.speed)})</b></div>
  `);
}

function openSleepTimer() {
  openModal("مؤقت النوم", `
    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">
      ${[15, 30, 45, 60, 90].map((m) => `<button class="chip-btn" data-min="${m}">${m} دقيقة</button>`).join("")}
      <button class="btn-danger" data-min="0">إيقاف المؤقت</button>
    </div>
  `, (body) => {
    body.querySelectorAll("[data-min]").forEach((btn) => btn.addEventListener("click", () => {
      const m = Number(btn.dataset.min);
      if (sleepTimer) clearInterval(sleepTimer);
      if (!m) {
        sleepEndTs = null;
        document.getElementById("sleep-label").textContent = "مؤقت النوم";
        dsp.fadeTo(1, 300);
        toast("تم إلغاء مؤقت النوم");
      } else {
        sleepEndTs = Date.now() + m * 60000;
        sleepTimer = setInterval(() => {
          const left = sleepEndTs - Date.now();
          if (left <= 0) {
            clearInterval(sleepTimer);
            sleepEndTs = null;
            audio.pause();
            dsp.fadeTo(1, 300);
            document.getElementById("sleep-label").textContent = "مؤقت النوم";
            syncPlayerUi();
            return;
          }
          if (left < 15000) dsp.fadeTo(Math.max(0.05, left / 15000), 800);
          document.getElementById("sleep-label").textContent = `${Math.ceil(left / 60000)}m`;
        }, 1000);
        toast(`سيتم الإيقاف بعد ${m} دقيقة`);
      }
      document.getElementById("modal-root").classList.add("hidden");
    }));
  });
}

function ico(name, cls = "ico") {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

const PRESET_LABEL = { flat: "مسطّح", bass: "باس", vocal: "غناء", rock: "روك", electronic: "إلكتروني", clarity: "نقاء", none: "بدون" };

const SOURCE_LABEL = { local: "ملف محلي", radio: "راديو", youtube: "يوتيوب", stream: "بث", podcast: "بودكاست" };

function subLine(tr) {
  const source = SOURCE_LABEL[tr.source] || "محلي";
  const artist = (tr.artist || "").trim();
  if (!artist || artist === source) return source;
  return `${artist} · ${source}`;
}

function trackBadge(tr) {
  if (tr.pending) return ` <span class="badge">قيد التنزيل</span>`;
  if (tr.offline) return ` <span class="badge">نسخة محلية</span>`;
  return "";
}

function renderTrackRow(tr, opts = {}) {
  const liked = db.likes.includes(tr.id);
  const canDownload = opts.download ?? (tr.source === "youtube");
  return `
    <div class="track-row" data-play="${esc(tr.id)}">
      <div class="cover-box sm">${esc((tr.title[0] || "W").toUpperCase())}</div>
      <div class="meta">
        <div class="title">${esc(tr.title)}</div>
        <div class="sub">${esc(subLine(tr))}${trackBadge(tr)}</div>
      </div>
      ${canDownload ? `<button class="icon-btn" data-dl="${esc(tr.id)}" title="تنزيل للاستماع دون اتصال">${ico("download")}</button>` : ""}
      <button class="icon-btn" data-like="${esc(tr.id)}">${ico(liked ? "heart-fill" : "heart")}</button>
    </div>
  `;
}

function wireTrackRows(container) {
  container.querySelectorAll("[data-play]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-like]") || e.target.closest("[data-dl]")) return;
      playTrack(el.dataset.play);
    });
  });
  container.querySelectorAll("[data-like]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLike(btn.dataset.like);
      btn.innerHTML = ico(db.likes.includes(btn.dataset.like) ? "heart-fill" : "heart");
    });
  });
  container.querySelectorAll("[data-dl]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      downloadCurrent(btn.dataset.dl);
    });
  });
}

function loudnessGain() {
  const v = db.kv.loudness || "loud";
  return v === "quiet" ? 0.65 : v === "normal" ? 0.85 : 1.0;
}

function updateHomeFlag() {
  const npOpen = !document.getElementById("now-playing").classList.contains("hidden");
  const modalOpen = !document.getElementById("modal-root").classList.contains("hidden");
  setAtHome(view === "home" && !npOpen && !modalOpen);
}

function renderNpSide() {
  const panel = document.getElementById("np-side-panel");
  const tr = currentTrack();
  if (npSideMode === "lyrics") {
    const lines = parseLrc(tr?.lrc || "[00:00.00]لا توجد كلمات متزامنة لهذا المقطع");
    panel.innerHTML = lines.map((l, i) => `<div class="lyric-line" data-t="${l.time}" data-i="${i}">${esc(l.text)}</div>`).join("");
    panel.querySelectorAll(".lyric-line").forEach((el) => {
      el.addEventListener("click", () => {
        if (Number(el.dataset.t) > 0 && Number.isFinite(audio.duration)) audio.currentTime = Number(el.dataset.t);
      });
    });
  } else if (npSideMode === "queue") {
    panel.innerHTML = `<h3 style="margin-top:0">قائمة الانتظار (${queue.length})</h3>` +
      queue.map((id) => getTrack(id)).filter(Boolean).map(renderTrackRow).join("");
    wireTrackRows(panel);
  } else {
    renderDspPanel(panel);
  }
}

function dspProcessed() {
  return audio === elDsp;
}

function refreshDspLock() {
  const processed = dspProcessed();
  document.querySelectorAll("[data-dsp-wrap]").forEach((wrap) => {
    wrap.classList.toggle("dsp-inert", !processed);
    const note = wrap.querySelector("[data-dsp-note]");
    if (note) note.classList.toggle("hidden", processed);
  });
}

function renderDspPanel(container) {
  container.dataset.dspWrap = "1";
  container.innerHTML = `
    <p class="sub dsp-note${dspProcessed() ? " hidden" : ""}" data-dsp-note>هذا المصدر يُبث كما هو ولا يمر عبر معالج الصوت، فالمعادل والتأثيرات لا تعمل عليه. تعمل مع الملفات المحفوظة والتنزيلات والبث المتوافق.</p>
    <div class="dsp-controls">
    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">
      ${Object.keys(EQ_PRESETS).map((p) => `<button class="chip-btn" data-preset="${p}">${PRESET_LABEL[p] || p}</button>`).join("")}
    </div>
    <div class="eq-grid">
      ${ISO_BANDS.map((f, i) => `
        <div class="eq-band">
          <input type="range" min="-12" max="12" step="0.5" value="${dsp.gains[i] || 0}" data-band="${i}" />
          <span>${f >= 1000 ? `${f / 1000}k` : f}</span>
        </div>
      `).join("")}
    </div>
    <div class="section-title">الصوت المكاني</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      ${[["off", "عادي"], ["8d", "دوران ثماني الأبعاد"], ["3d", "مجسّم ثلاثي الأبعاد"]].map(([m, label]) => `<button class="chip-btn ${dsp.spatialMode === m ? "btn-primary" : ""}" data-spatial="${m}">${label}</button>`).join("")}
    </div>
    <div class="section-title">السرعة والتأثير</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      ${[["normal", "عادي ×1.0"], ["slowed", "مبطّأ + صدى"], ["nightcore", "سريع ×1.25"]].map(([m, label]) => `<button class="chip-btn ${dsp.remixMode === m ? "btn-primary" : ""}" data-remix="${m}">${label}</button>`).join("")}
    </div>
    <div class="section-title">تصحيح السماعات</div>
    <div class="setting-row">
      <span>طراز السماعة</span>
      <select id="dsp-autoeq">
        ${Object.entries(AUTOEQ_PROFILES).map(([k, p]) => `<option value="${k}" ${(db.kv.autoeq || "none") === k ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
      </select>
    </div>
    <div class="setting-row" style="margin-top:10px">
      <span>التلاشي بين المقاطع (${Number(db.kv.crossfade || 0)} ثانية)</span>
      <input id="dsp-xfade" type="range" min="0" max="12" step="1" value="${Number(db.kv.crossfade || 0)}" />
    </div>
    <div class="setting-row" style="margin-top:10px">
      <span>تسوية مستوى الصوت</span>
      <select id="dsp-loud">
        ${["quiet", "normal", "loud"].map((m) => `<option value="${m}" ${(db.kv.loudness || "loud") === m ? "selected" : ""}>${({ quiet: "هادئ", normal: "عادي", loud: "عالٍ" })[m]}</option>`).join("")}
      </select>
    </div>
    <div class="setting-row" style="margin-top:10px">
      <span>التوازن بين السماعتين</span>
      <input id="dsp-bal" type="range" min="-1" max="1" step="0.05" value="${dsp.balance}" />
    </div>
    </div>
  `;
  refreshDspLock();
  container.querySelectorAll("[data-preset]").forEach((btn) => btn.addEventListener("click", () => {
    dsp.ensureInit();
    dsp.applyPreset(btn.dataset.preset);
    db.kv.eqPreset = btn.dataset.preset;
    saveDb();
    renderDspPanel(container);
    toast(`المعادل: ${PRESET_LABEL[btn.dataset.preset] || btn.dataset.preset}`);
  }));
  container.querySelectorAll("[data-band]").forEach((inp) => inp.addEventListener("input", () => {
    dsp.ensureInit();
    dsp.setBand(Number(inp.dataset.band), inp.value);
  }));
  container.querySelectorAll("[data-spatial]").forEach((btn) => btn.addEventListener("click", () => {
    dsp.ensureInit();
    dsp.setSpatial(btn.dataset.spatial);
    db.kv.spatial = btn.dataset.spatial;
    saveDb();
    renderDspPanel(container);
  }));
  container.querySelectorAll("[data-remix]").forEach((btn) => btn.addEventListener("click", () => {
    dsp.ensureInit();
    dsp.setRemix(btn.dataset.remix);
    db.kv.remix = btn.dataset.remix;
    saveDb();
    renderDspPanel(container);
  }));
  container.querySelector("#dsp-autoeq")?.addEventListener("change", (e) => {
    dsp.ensureInit();
    const profile = AUTOEQ_PROFILES[e.target.value] || AUTOEQ_PROFILES.none;
    db.kv.autoeq = e.target.value;
    profile.bands.forEach((v, i) => dsp.setBand(i, v));
    saveDb();
    renderDspPanel(container);
    toast(`AutoEq: ${profile.label}`);
  });
  container.querySelector("#dsp-xfade")?.addEventListener("input", (e) => {
    db.kv.crossfade = e.target.value;
    saveDb();
  });
  container.querySelector("#dsp-loud")?.addEventListener("change", (e) => {
    db.kv.loudness = e.target.value;
    const gain = e.target.value === "quiet" ? 0.65 : e.target.value === "normal" ? 0.85 : 1.0;
    dsp.fadeTo(gain, 250);
    saveDb();
    toast(`تسوية الصوت: ${({ quiet: "هادئ", normal: "عادي", loud: "عالٍ" })[e.target.value]}`);
  });
  container.querySelector("#dsp-bal")?.addEventListener("input", (e) => {
    dsp.ensureInit();
    dsp.setBalance(e.target.value);
  });
}

async function searchRadio(query = "chill") {
  try {
    const res = await fetch(`https://de1.api.radio-browser.info/json/stations/search?name=${encodeURIComponent(query)}&limit=18&order=votes&reverse=true`);
    const items = await res.json();
    radioResults = items.filter((s) => s.url_resolved).map((s) => ({
      id: `rb-${s.stationuuid}`,
      title: s.name.trim(),
      artist: `${s.country || "عالمي"} · ${s.bitrate || 128} kbps`,
      album: "Radio Browser",
      url: s.url_resolved,
      source: "radio",
      duration: 0,
      lrc: `[00:00.00]${s.name.trim()}\n[00:15.00]بث مباشر عبر Radio Browser`,
    }));
  } catch (_) {
    radioResults = [];
  }
  return radioResults;
}

function renderRadioCustomForm(root) {
  const form = root.querySelector("#custom-radio-form");
  if (!form) return;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = root.querySelector("#cr-name").value.trim();
    const url = root.querySelector("#cr-url").value.trim();
    if (!name || !url) return;
    db.tracks.unshift({ id: `rb-custom-${Date.now()}`, title: name, artist: "Custom Radio", album: "Stream", url, source: "radio", duration: 0, lrc: "" });
    saveDb();
    form.reset();
    renderView();
    toast("تمت إضافة المحطة");
  });
}

function renderPodcastsView(root) {
  const subs = db.podcasts || [];
  const list = podcastResults.length ? podcastResults : subs;
  root.innerHTML = `
    <div class="page-head"><h1>البودكاست</h1></div>
    <div style="display:flex;gap:8px;margin-bottom:14px">
      <input id="pod-q" class="input-box" style="margin:0" placeholder="ابحث عن بودكاست..." />
      <button id="pod-go" class="btn-primary">بحث</button>
    </div>
    <div id="pod-list" class="card-grid">
      ${list.length ? list.map((p) => {
        const isSub = subs.some((s) => s.id === p.id);
        return `
          <div class="media-card" data-pod="${esc(p.id)}">
            <div class="cover-box md">${esc((p.title[0] || "P").toUpperCase())}</div>
            <div style="font-weight:700;font-size:13.5px">${esc(p.title)}</div>
            <div class="sub" style="margin-bottom:8px">${esc(p.artist)}</div>
            <button class="${isSub ? "btn-danger" : "btn-primary"} full-btn" data-sub="${esc(p.id)}">${isSub ? "إلغاء الاشتراك" : "اشتراك"}</button>
          </div>
        `;
      }).join("") : `<p class="sub">ابحث عن أي بودكاست عبر خدمة iTunes (بدون مفتاح أو حساب).</p>`}
    </div>
  `;
  root.querySelector("#pod-go").addEventListener("click", async () => {
    const q = root.querySelector("#pod-q").value.trim() || "tech";
    toast("جاري البحث...");
    podcastResults = await searchPodcasts(q);
    renderPodcastsView(root);
  });
  root.querySelectorAll("[data-pod]").forEach((card) => card.addEventListener("click", (e) => {
    if (e.target.closest("[data-sub]")) return;
    const item = list.find((x) => x.id === card.dataset.pod);
    if (item) openPodcast(item);
  }));
  root.querySelectorAll("[data-sub]").forEach((btn) => btn.addEventListener("click", () => {
    const item = list.find((x) => x.id === btn.dataset.sub);
    if (!item) return;
    db.podcasts = db.podcasts || [];
    if (db.podcasts.some((s) => s.id === item.id)) db.podcasts = db.podcasts.filter((s) => s.id !== item.id);
    else db.podcasts.unshift(item);
    saveDb();
    renderPodcastsView(root);
  }));
}

async function openPodcast(p) {
  openModal(p.title, `<div class="state-line"><span class="spinner"></span> جاري جلب الحلقات…</div>`, (body) => {
    const id = String(p.id).replace(/^pod-/, "");
    fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&entity=podcastEpisode&limit=30`)
      .then((r) => r.json())
      .then((data) => {
        const episodes = (data.results || [])
          .filter((r) => r.kind === "podcast-episode" && r.previewUrl)
          .map((r) => ({
            id: `ep-${r.trackId}`,
            title: r.trackName || "حلقة",
            artist: p.title,
            album: p.title,
            url: r.previewUrl,
            source: "podcast",
            duration: Math.round((r.trackTimeMillis || 0) / 1000),
            lrc: "",
          }));
        podcastEpisodes = remember(episodes);
        body.innerHTML = episodes.length
          ? `<p class="sub" style="margin:0 0 10px">${episodes.length} حلقة — اضغط أي حلقة للتشغيل.</p>` +
            episodes.map((ep) => renderTrackRow(ep)).join("")
          : `<p class="sub">لا حلقات متاحة لهذا البودكاست من iTunes.</p>`;
        wireTrackRows(body);
      })
      .catch(() => {
        body.innerHTML = `<p class="sub">تعذّر جلب الحلقات — تحقق من الاتصال.</p>`;
      });
  });
}

function renderAddonsView(root) {
  const sbOn = db.kv.sponsorBlock === "true";
  root.innerHTML = `
    <div class="page-head"><h1>الإضافات</h1></div>

    <div class="section-title">تخطي المقاطع غير الموسيقية</div>
    <p class="sub" style="margin:0 0 10px">يقرأ فواصل SponsorBlock لمقطع يوتيوب الذي تشغّله ويقفزها تلقائيًا.</p>
    <div class="setting-row"><span>تفعيل تخطي الفواصل</span><input id="opt-sb" type="checkbox" ${sbOn ? "checked" : ""} /></div>

    <div class="section-title">استيراد قائمة تشغيل</div>
    <p class="sub" style="margin:0 0 10px">ملف CSV من Spotify أو Exportify أو TuneMyMusic. يظهر كل سطر في المكتبة، ويُشغَّل من يوتيوب عند الضغط عليه.</p>
    <div class="setting-row">
      <span>اختر ملف القائمة</span>
      <label class="btn-primary" style="cursor:pointer">استيراد<input id="csv-import" type="file" accept=".csv,text/csv" hidden /></label>
    </div>
    <div id="csv-result"></div>

    <div class="section-title">خادم Subsonic / Navidrome / Airsonic</div>
    <p class="sub" style="margin:0 0 10px">يُختبر الاتصال فعليًا عبر /rest/ping.view. تصفح مكتبة السيرفر وتشغيلها غير مبنيين بعد في هذا الإصدار؛ هذا القسم يحفظ بيانات الخادم ويؤكد أنها تعمل.</p>
    <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:8px">
      <input id="sub-url" class="input-box" style="margin:0" placeholder="https://music.example.com" value="${esc(db.kv.subsonicUrl || "")}" />
      <div style="display:flex;gap:8px">
        <input id="sub-user" class="input-box" style="margin:0" placeholder="اسم المستخدم" value="${esc(db.kv.subsonicUser || "")}" />
        <input id="sub-tok" class="input-box" style="margin:0" placeholder="رمز/كلمة المرور" value="${esc(db.kv.subsonicToken || "")}" />
      </div>
      <button id="sub-test" class="btn-primary">اختبار الاتصال</button>
    </div>
    <div id="sub-result"></div>

    <div class="section-title">مصادر الإضافات</div>
    <p class="sub" style="margin:0 0 10px">روابط إضافات متوافقة (AerTune وشبيهاتها) كانت تُحفظ هنا في النسخة الأصلية. الرابط يُحفظ ويظهر في القائمة، لكن لا يوجد محرك يقرأه في هذا الإصدار، فالمصادر الإضافية لا تتفعّل بعد.</p>
    <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:8px">
      <input id="addon-url" class="input-box" style="margin:0" placeholder="https://…/manifest.json" />
      <button id="addon-add" class="btn-primary full-btn">إضافة رابط</button>
    </div>
    <div id="addon-list">${(db.kv.addonUrls || []).length ? (db.kv.addonUrls || []).map((u, i) => `<div class="setting-row"><span style="overflow:hidden;text-overflow:ellipsis">${esc(u)}</span><button class="btn-danger" data-adel="${i}">حذف</button></div>`).join("") : `<p class="sub">لا روابط محفوظة.</p>`}</div>

    <div class="section-title">تسجيل الاستماع في ListenBrainz</div>
    <p class="sub" style="margin:0 0 10px">ضع رمز المستخدم من صفحتك على listenbrainz.org. عند التشغيل يُرسل التطبيق «يُشغّل الآن» فعليًا إلى ListenBrainz.</p>
    <div class="setting-row"><span>رمز مستخدم ListenBrainz</span><input id="lb-tok" class="input-box" style="margin:0;max-width:200px" value="${esc(db.kv.listenbrainz || "")}" placeholder="رمز المستخدم" /></div>
    <div class="setting-row"><span>حالة التسجيل</span><span class="sub" id="lb-state">${db.kv.listenbrainz ? "جاهز" : "لا رمز محفوظ"}</span></div>

    <div class="section-title">Last.fm</div>
    <p class="sub" style="margin:0 0 10px">يحتاج Last.fm مفتاحًا وسرًا وتوقيعًا يُحسب خارج التطبيق، فلا يمكن إرسال الاستماع إليه من الهاتف مباشرة. استخدم ListenBrainz أعلاه.</p>
    <div class="setting-row"><span>مفتاح Last.fm</span><input id="lfm-key" class="input-box" style="margin:0;max-width:200px" value="${esc(db.kv.lastfmKey || "")}" disabled /></div>

    <div class="section-title">تصفية المحتوى</div>
    <div class="setting-row"><span>إخفاء المحتوى الفاضح</span><input id="opt-exp" type="checkbox" ${db.kv.hideExplicit === "true" ? "checked" : ""} /></div>
    <p class="sub" style="margin:-6px 0 12px">يخفي من نتائج البحث والمكتبة كل ما يحمل وسم المحتوى الفاضح في عنوانه.</p>

    <div class="section-title">التحديثات</div>
    <div class="setting-row"><span>الإصدار الحالي</span><span class="sub">${esc(appVersion() || "1.2.2")}</span></div>
    <div class="setting-row"><span>فحص التحديثات</span><button id="btn-check-upd" class="btn-secondary">فحص</button></div>
    <div id="upd-result"></div>
  `;

  root.querySelector("#opt-sb").addEventListener("change", (e) => {
    db.kv.sponsorBlock = String(e.target.checked);
    saveDb();
    toast(e.target.checked ? "تم تفعيل تخطي الفواصل" : "تم إيقاف تخطي الفواصل");
  });

  root.querySelector("#csv-import").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    const out = root.querySelector("#csv-result");
    if (!file) return;
    const rows = parsePlaylistCsv(await file.text());
    if (!rows.length) {
      out.innerHTML = `<p class="sub">لم أجد أعمدة عنوان/فنان في هذا الملف.</p>`;
      return;
    }
    const plName = file.name.replace(/\.[^.]+$/, "");
    const tracks = rows.map((r, i) => ({
      id: `csv-${Date.now()}-${i}`,
      title: r.title,
      artist: r.artist,
      album: plName,
      url: "",
      query: `${r.title} ${r.artist}`.trim(),
      needsResolve: true,
      source: "youtube",
      duration: 0,
      lrc: "",
    }));
    remember(tracks);
    db.tracks.unshift(...tracks);
    db.playlists.unshift({ id: `pl-${Date.now()}`, name: plName, trackIds: tracks.map((t) => t.id) });
    saveDb();
    out.innerHTML = `<p class="sub">تم استيراد ${tracks.length} مقطعًا إلى قائمة «${esc(plName)}».</p>`;
    toast("تم استيراد القائمة");
  });

  root.querySelector("#sub-test").addEventListener("click", async () => {
    const u = root.querySelector("#sub-url").value.trim();
    const user = root.querySelector("#sub-user").value.trim();
    const tok = root.querySelector("#sub-tok").value.trim();
    const out = root.querySelector("#sub-result");
    db.kv.subsonicUrl = u; db.kv.subsonicUser = user; db.kv.subsonicToken = tok; saveDb();
    if (!u || !user || !tok) { out.innerHTML = `<p class="sub">املأ الرابط واسم المستخدم والرمز أولًا.</p>`; return; }
    out.innerHTML = `<div class="state-line"><span class="spinner"></span> جاري الاتصال بالخادم…</div>`;
    try {
      const ok = await testSubsonicServer(u, user, tok, "wt");
      out.innerHTML = ok
        ? `<p class="sub">تم الاتصال بالخادم بنجاح — البيانات صحيحة.</p>`
        : `<p class="sub">وصل الطلب لكن الخادم رفض المصادقة. تحقق من اسم المستخدم والرمز.</p>`;
    } catch (_) {
      out.innerHTML = `<p class="sub">تعذّر الوصول إلى الخادم — تحقق من الرابط واتصال الشبكة.</p>`;
    }
  });

  const addonList = root.querySelector("#addon-list");
  const paintAddons = () => {
    const urls = db.kv.addonUrls || [];
    addonList.innerHTML = urls.length
      ? urls.map((u, i) => `<div class="setting-row"><span style="overflow:hidden;text-overflow:ellipsis">${esc(u)}</span><button class="btn-danger" data-adel="${i}">حذف</button></div>`).join("")
      : `<p class="sub">لا روابط محفوظة.</p>`;
    addonList.querySelectorAll("[data-adel]").forEach((b) => b.addEventListener("click", () => {
      db.kv.addonUrls = (db.kv.addonUrls || []).filter((_, i) => i !== Number(b.dataset.adel));
      saveDb();
      paintAddons();
    }));
  };
  paintAddons();
  root.querySelector("#addon-add").addEventListener("click", () => {
    const inp = root.querySelector("#addon-url");
    const url = inp.value.trim();
    if (!/^https?:\/\//i.test(url)) { toast("اكتب رابطًا يبدأ بـ http أو https"); return; }
    db.kv.addonUrls = [...(db.kv.addonUrls || []), url];
    saveDb();
    inp.value = "";
    paintAddons();
    toast("تم حفظ الرابط — لا محرك يقرأه بعد");
  });

  root.querySelector("#lb-tok").addEventListener("change", (e) => {
    db.kv.listenbrainz = e.target.value.trim();
    saveDb();
    root.querySelector("#lb-state").textContent = db.kv.listenbrainz ? "جاهز" : "لا رمز محفوظ";
    toast(db.kv.listenbrainz ? "تم حفظ رمز ListenBrainz" : "تم مسح الرمز");
  });

  root.querySelector("#opt-exp").addEventListener("change", (e) => {
    db.kv.hideExplicit = String(e.target.checked);
    saveDb();
    toast(e.target.checked ? "سيُخفى المحتوى الفاضح من النتائج" : "سيظهر كل المحتوى");
  });

  root.querySelector("#btn-check-upd").addEventListener("click", async () => {
    const out = root.querySelector("#upd-result");
    out.innerHTML = `<div class="state-line"><span class="spinner"></span> جاري الفحص…</div>`;
    try {
      const rel = await checkLatestRelease("9nndr/wavetune");
      if (!rel) { out.innerHTML = `<p class="sub">تعذّر الوصول إلى صفحة الإصدارات.</p>`; return; }
      const current = (appVersion() || "1.2.2").replace(/^v/, "");
      const latest = String(rel.tag || "").replace(/^v/, "");
      if (latest && latest !== current) {
        out.innerHTML = `<div class="empty-state">
          <div class="empty-title">يتوفر إصدار ${esc(latest)}</div>
          <p class="sub">أنت على ${esc(current)}.</p>
          <button id="upd-open" class="btn-primary">فتح صفحة التنزيل</button>
        </div>`;
        out.querySelector("#upd-open").addEventListener("click", () => {
          if (!openUrl(rel.url)) toast(rel.url);
        });
      } else {
        out.innerHTML = `<p class="sub">أنت على أحدث إصدار (${esc(current)}).</p>`;
      }
    } catch (_) {
      out.innerHTML = `<p class="sub">تعذّر الفحص — تحقق من الاتصال.</p>`;
    }
  });
}

function friendlyNativeError(code = "") {
  const map = {
    "no-audio-stream": "لم أجد مسار صوت في هذا المقطع.",
    "extractor-down": "خدمة يوتيوب لم تُجب الآن. جرّب بعد قليل.",
    "native-timeout": "انتهت المهلة قبل أن يجيب المستخرِج.",
    "native-unavailable": "هذه نسخة المتصفح — لا مستخرِج صوت هنا.",
  };
  return map[code] || "تعذّر جلب النتائج من يوتيوب. جرّب مرة أخرى.";
}

function renderYouTubeState(res) {
  if (!nativeAvailable()) {
    res.innerHTML = `<div class="empty-state">
      <div class="empty-title">البحث من يوتيوب يعمل داخل تطبيق أندرويد</div>
      <p class="sub">هذه نسخة المتصفح: لا يوجد مستخرِج صوت هنا. على الهاتف يبحث التطبيق في يوتيوب، يشغّل الصوت، ويسمح بتنزيله للاستماع دون اتصال.</p>
      <p class="sub">على الكمبيوتر جرّب «المكتبة» أو «الراديو».</p>
    </div>`;
    return;
  }
  if (ytState.status === "loading") {
    res.innerHTML = `<div class="state-line"><span class="spinner"></span> جاري البحث في يوتيوب…</div>`;
    return;
  }
  if (ytState.status === "error") {
    res.innerHTML = `<div class="empty-state">
      <div class="empty-title">تعذّر البحث في يوتيوب</div>
      <p class="sub">${esc(ytState.message || "لم يستجب المستخرِج")}</p>
      <button id="yt-retry" class="btn-secondary">إعادة المحاولة</button>
    </div>`;
    res.querySelector("#yt-retry")?.addEventListener("click", () => runYouTubeSearch(res, lastQuery));
    return;
  }
  if (ytState.status === "empty") {
    res.innerHTML = `<p class="sub">لا نتائج لهذا البحث.</p>`;
    return;
  }
  if (ytResults.length) {
    res.innerHTML = ytResults.map((t) => renderTrackRow(t, { download: true })).join("");
    wireTrackRows(res);
    return;
  }
  res.innerHTML = `<p class="sub">اكتب اسم أغنية أو فنان ثم اضغط بحث.</p>`;
}

async function runYouTubeSearch(res, q) {
  if (!q) return;
  if (!nativeAvailable()) { renderYouTubeState(res); return; }
  ytState = { status: "loading", message: "" };
  renderYouTubeState(res);
  try {
    const out = await searchYouTube(q);
    if (!out.ok) {
      ytResults = [];
      ytState = { status: out.empty ? "empty" : "error", message: friendlyNativeError(out.error) };
    } else {
      ytResults = remember(out.items.filter((i) => !hideExplicitOn() || !isExplicitTrack(i)).map((i) => ({
        id: i.id || `yt-${i.url}`,
        title: i.title || "مقطع",
        artist: "",
        album: "يوتيوب",
        url: "",
        pageUrl: i.url,
        videoId: videoIdFromUrl(i.url),
        needsResolve: true,
        duration: Number(i.duration) || 0,
        source: "youtube",
        lrc: "",
      })));
      ytState = { status: "ok", message: "" };
    }
  } catch (e) {
    ytResults = [];
    ytState = {
      status: "error",
      message: e && e.message === "native-timeout" ? "انتهت المهلة قبل أن يجيب المستخرِج" : "تعذّر الوصول إلى المستخرِج",
    };
  }
  renderYouTubeState(res);
}

function renderLibrarySearch(res, q) {
  const query = (q || "").toLowerCase();
  const rows = db.tracks
    .filter((t) => !hideExplicitOn() || !isExplicitTrack(t))
    .filter((t) => !query || t.title.toLowerCase().includes(query) || t.artist.toLowerCase().includes(query));
  res.innerHTML = rows.length
    ? rows.map(renderTrackRow).join("")
    : `<p class="sub">لا يوجد في مكتبتك ما يطابق «${esc(q || "")}».</p>`;
  wireTrackRows(res);
}

async function runRadioSearch(res, q) {
  res.innerHTML = `<div class="state-line"><span class="spinner"></span> جاري البحث في الراديو…</div>`;
  const items = await searchRadio(q || "chill");
  res.innerHTML = items.length
    ? items.map((t) => renderTrackRow(t)).join("")
    : `<p class="sub">لا محطات بهذا الاسم — جرّب كلمة أخرى.</p>`;
  wireTrackRows(res);
}

function openPlaylist(pl) {
  openModal(pl.name, `<div id="pl-body"></div>`, (body) => {
    const host = body.querySelector("#pl-body");
    const draw = () => {
      const tracks = pl.trackIds.map(getTrack).filter(Boolean);
      const others = db.tracks.filter((t) => !pl.trackIds.includes(t.id)).slice(0, 60);
      host.innerHTML = `
        <p class="sub" style="margin:0 0 10px">${tracks.length} مقطع</p>
        ${tracks.length ? tracks.map((t) => `
          <div class="setting-row">
            <span style="overflow:hidden;text-overflow:ellipsis">${esc(t.title)}</span>
            <div style="display:flex;gap:6px">
              <button class="icon-btn" data-pl-play="${esc(t.id)}">${ico("play")}</button>
              <button class="icon-btn" data-pl-rm="${esc(t.id)}">${ico("close")}</button>
            </div>
          </div>`).join("") : `<p class="sub">القائمة فارغة.</p>`}
        <div class="section-title">أضف من المكتبة</div>
        ${others.length ? `
          <select id="pl-add-sel" class="input-box">
            ${others.map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join("")}
          </select>
          <button id="pl-add" class="btn-primary full-btn" style="margin-top:10px">إضافة إلى القائمة</button>` : `<p class="sub">كل مقاطع مكتبتك في هذه القائمة.</p>`}
        <button id="pl-del" class="btn-danger full-btn" style="margin-top:10px">حذف القائمة</button>
      `;
      host.querySelectorAll("[data-pl-play]").forEach((b) => b.addEventListener("click", () => {
        queue = [...pl.trackIds];
        playTrack(b.dataset.plPlay);
      }));
      host.querySelectorAll("[data-pl-rm]").forEach((b) => b.addEventListener("click", () => {
        pl.trackIds = pl.trackIds.filter((id) => id !== b.dataset.plRm);
        saveDb();
        draw();
      }));
      host.querySelector("#pl-add")?.addEventListener("click", () => {
        const id = host.querySelector("#pl-add-sel").value;
        if (!id) return;
        pl.trackIds.push(id);
        saveDb();
        draw();
        toast("تمت الإضافة إلى القائمة");
      });
      host.querySelector("#pl-del").addEventListener("click", () => {
        db.playlists = db.playlists.filter((p) => p.id !== pl.id);
        saveDb();
        document.getElementById("modal-root").classList.add("hidden");
        renderView();
        toast("تم حذف القائمة");
      });
    };
    draw();
  });
}

function renderView() {
  const root = document.getElementById("view-root");
  document.querySelectorAll(".nav-item, .bnav").forEach((b) => b.classList.toggle("active", b.dataset.view === view));

  if (view === "podcasts") return renderPodcastsView(root);
  if (view === "addons") return renderAddonsView(root);

  if (view === "home") {
    root.innerHTML = `
      <div class="page-head">
        <div>
          <h1>مرحبًا بك في WaveTune</h1>
          <p class="sub">نسخة مبنية من الصفر بالكامل — صوت، معادل 15 تردد، مجسّم وثماني الأبعاد، راديو مباشر، كلمات متزامنة</p>
        </div>
        <div style="display:flex;gap:8px">
          <button id="home-open-np" class="btn-primary">المشغل الكامل</button>
        </div>
      </div>
      <div class="mood-row">
        ${[["Chill","هادئ"],["Focus","تركيز"],["Ambient","أجواء"],["Arabic","عربي"],["Electronic","إلكتروني"],["Lo-Fi","لو-فاي"]].map(([k,label]) => `<button class="chip-btn" data-mood="${k}">${label}</button>`).join("")}
      </div>
      <div class="section-title">قوائمك اليومية</div>
      <div class="card-grid">
        ${db.playlists.map((pl) => `
          <div class="media-card" data-pl="${esc(pl.id)}">
            <div class="cover-box md">${esc((pl.name[0] || "P").toUpperCase())}</div>
            <div style="font-weight:700">${esc(pl.name)}</div>
            <div class="sub">${pl.trackIds.length} مقاطع</div>
          </div>
        `).join("")}
      </div>
      <div class="section-title">جاهز للتشغيل الآن</div>
      <div>${db.tracks.slice(0, 10).map(renderTrackRow).join("")}</div>
    `;
    root.querySelector("#home-open-np").addEventListener("click", () => document.getElementById("now-playing").classList.remove("hidden"));
    root.querySelectorAll("[data-mood]").forEach((btn) => btn.addEventListener("click", () => { view = "radio"; renderView(); searchRadio(btn.dataset.mood).then(() => renderView()); }));
    root.querySelectorAll("[data-pl]").forEach((card) => card.addEventListener("click", () => {
      const pl = db.playlists.find((p) => p.id === card.dataset.pl);
      if (pl && pl.trackIds.length) {
        queue = [...pl.trackIds];
        playTrack(queue[0]);
      }
    }));
    wireTrackRows(root);
    return;
  }

  if (view === "search") {
    const sources = [["youtube", "يوتيوب"], ["library", "المكتبة"], ["radio", "الراديو"]];
    const ph = searchSource === "youtube" ? "اسم أغنية أو فنان" : searchSource === "radio" ? "اسم المحطة أو النوع أو الدولة" : "ابحث في مكتبتك";
    root.innerHTML = `
      <div class="page-head"><h1>البحث</h1></div>
      <div class="src-chips">
        ${sources.map(([k, label]) => `<button class="chip-btn ${searchSource === k ? "btn-primary" : ""}" data-src="${k}">${label}</button>`).join("")}
      </div>
      <div style="display:flex;gap:8px;margin-bottom:14px">
        <input id="search-box" class="input-box" style="margin:0" placeholder="${ph}" value="${esc(lastQuery)}" />
        <button id="search-go" class="btn-primary">بحث</button>
      </div>
      <div id="search-results"></div>
    `;
    const box = root.querySelector("#search-box");
    const res = root.querySelector("#search-results");
    const run = () => {
      lastQuery = box.value.trim();
      if (searchSource === "youtube") runYouTubeSearch(res, lastQuery);
      else if (searchSource === "radio") runRadioSearch(res, lastQuery || "chill");
      else renderLibrarySearch(res, lastQuery);
    };
    root.querySelectorAll("[data-src]").forEach((b) => b.addEventListener("click", () => {
      searchSource = b.dataset.src;
      renderView();
    }));
    root.querySelector("#search-go").addEventListener("click", run);
    box.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); run(); }
    });
    box.addEventListener("input", () => {
      if (searchSource === "library") { lastQuery = box.value.trim(); renderLibrarySearch(res, lastQuery); }
    });
    if (searchSource === "youtube") renderYouTubeState(res);
    else if (searchSource === "radio") {
      if (radioResults.length) { res.innerHTML = radioResults.map(renderTrackRow).join(""); wireTrackRows(res); }
      else runRadioSearch(res, lastQuery || "chill");
    } else renderLibrarySearch(res, lastQuery);
    return;
  }

  if (view === "radio") {
    root.innerHTML = `
      <div class="page-head"><h1>الراديو المباشر (50,000+ محطة)</h1></div>
      <div style="display:flex;gap:8px;margin-bottom:14px">
        <input id="rb-q" class="input-box" style="margin:0" placeholder="ابحث بالاسم أو النوع أو الدولة" />
        <button id="rb-go" class="btn-primary">بحث</button>
      </div>
      <form id="custom-radio-form" class="wrap-row" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px">
        <input id="cr-name" class="input-box" style="margin:0" placeholder="اسم المحطة" required />
        <input id="cr-url" class="input-box" style="margin:0" placeholder="رابط البث المباشر" required />
        <button class="btn-secondary" type="submit">إضافة</button>
      </form>
      <div id="rb-list">${(radioResults.length ? radioResults : db.tracks.filter((t) => t.source === "radio")).map(renderTrackRow).join("")}</div>
    `;
    renderRadioCustomForm(root);
    wireTrackRows(root.querySelector("#rb-list"));
    root.querySelector("#rb-go").addEventListener("click", async () => {
      const q = root.querySelector("#rb-q").value.trim() || "chill";
      const items = await searchRadio(q);
      root.querySelector("#rb-list").innerHTML = items.map(renderTrackRow).join("") || `<p class="sub">لم يتم العثور على محطات</p>`;
      wireTrackRows(root.querySelector("#rb-list"));
    });
    return;
  }

  if (view === "library") {
    const likedTracks = db.likes.map(getTrack).filter(Boolean);
    const downloads = db.tracks.filter((t) => t.offline);
    root.innerHTML = `
      <div class="page-head">
        <h1>المكتبة</h1>
        <button id="new-pl-btn" class="btn-primary">${ico("plus")} قائمة تشغيل</button>
      </div>
      <div class="section-title">قوائم التشغيل (${db.playlists.length})</div>
      <div class="card-grid">
        ${db.playlists.map((pl) => `
          <div class="media-card" data-pl-open="${esc(pl.id)}">
            <div class="cover-box md">${esc((pl.name[0] || "P").toUpperCase())}</div>
            <div style="font-weight:700">${esc(pl.name)}</div>
            <div class="sub">${pl.trackIds.length} مقاطع</div>
          </div>
        `).join("")}
      </div>
      <div class="section-title">التنزيلات (${downloads.length})</div>
      <div>${downloads.length ? downloads.map(renderTrackRow).join("") : `<p class="sub">لا تنزيلات بعد — نزّل مقطعًا من يوتيوب ليعمل دون اتصال.</p>`}</div>
      <div class="section-title">المفضلة (${likedTracks.length})</div>
      <div>${likedTracks.length ? likedTracks.map(renderTrackRow).join("") : `<p class="sub">لا توجد أغاني مفضلة بعد.</p>`}</div>
      <div class="section-title">السجل الأخير (${db.history.length})</div>
      <div>${db.history.slice(0, 12).map((h) => `<div class="track-row" data-play="${esc(h.id)}"><div class="meta"><div class="title">${esc(h.title)}</div><div class="sub">${esc(subLine(h))}</div></div></div>`).join("")}</div>
    `;
    wireTrackRows(root);
    root.querySelectorAll("[data-pl-open]").forEach((card) => card.addEventListener("click", () => {
      const pl = db.playlists.find((p) => p.id === card.dataset.plOpen);
      if (pl) openPlaylist(pl);
    }));
    root.querySelector("#new-pl-btn").addEventListener("click", () => {
      openModal("قائمة تشغيل جديدة", `<input id="pl-name" class="input-box" placeholder="اسم القائمة" /><button id="pl-save" class="btn-primary full-btn">إنشاء</button>`, (body) => {
        body.querySelector("#pl-save").addEventListener("click", () => {
          const name = body.querySelector("#pl-name").value.trim();
          if (!name) return;
          db.playlists.unshift({ id: `pl-${Date.now()}`, name, trackIds: [] });
          saveDb();
          document.getElementById("modal-root").classList.add("hidden");
          renderView();
          toast("تم إنشاء القائمة");
        });
      });
    });
    return;
  }

  if (view === "dsp") {
    root.innerHTML = `<div class="page-head"><h1>الصوت والمعادل — 15 تردد</h1><button id="btn-sig" class="btn-secondary">مسار الصوت</button></div><div id="dsp-host"></div>`;
    root.querySelector("#btn-sig").addEventListener("click", openSignalPath);
    renderDspPanel(root.querySelector("#dsp-host"));
    return;
  }

  if (view === "stats") {
    const topId = Object.entries(db.stats.byTrack || {}).sort((a, b) => b[1] - a[1])[0]?.[0];
    const top = topId ? getTrack(topId) : null;
    root.innerHTML = `
      <div class="wrapped-card">
        <div style="font-size:13px;opacity:.85">حصيلتك على ويف تيون</div>
        <h1 style="margin:6px 0">${db.stats.plays || 0} عملية تشغيل</h1>
        <p style="margin:0;opacity:.9">${top ? `المقطع الأكثر تشغيلًا: ${esc(top.title)}` : "ابدأ الاستماع لتظهر إحصائياتك هنا"}</p>
      </div>
      <div class="stat-grid">
        <div class="stat-box"><div class="stat-val">${db.likes.length}</div><div class="sub">الإعجابات</div></div>
        <div class="stat-box"><div class="stat-val">${db.playlists.length}</div><div class="sub">قوائم التشغيل</div></div>
        <div class="stat-box"><div class="stat-val">${db.tracks.length}</div><div class="sub">المقاطع المحفوظة</div></div>
      </div>
    `;
    return;
  }

  if (view === "settings") {
    root.innerHTML = `
      <div class="page-head"><h1>الإعدادات والنسخ الاحتياطي</h1></div>
      <div class="setting-row"><span>المظهر</span><select id="set-theme"><option value="dark" ${db.kv.theme === "dark" ? "selected" : ""}>داكن</option><option value="amoled" ${db.kv.theme === "amoled" ? "selected" : ""}>أسود AMOLED</option><option value="light" ${db.kv.theme === "light" ? "selected" : ""}>فاتح</option></select></div>
      <div class="setting-row"><span>اللون الرئيسي</span><div class="swatch-row">${["#8b5cf6","#ec4899","#ef4444","#f59e0b","#10b981","#06b6d4"].map((c) => `<button class="swatch${(db.kv.accent || "#8b5cf6") === c ? " on" : ""}" data-accent="${c}" style="background:${c}"></button>`).join("")}<input id="set-accent" class="accent-pick" type="color" value="${esc(db.kv.accent || "#8b5cf6")}" title="لون مخصص" /></div></div>
      <div class="setting-row"><span>اللغة</span><select id="set-lang"><option value="ar" selected>العربية — من اليمين إلى اليسار</option><option value="en" disabled>الإنجليزية — غير متوفر</option></select></div>
      <p class="sub" style="margin:-6px 0 12px">الواجهة عربية بالكامل في هذا الإصدار، ولا توجد نسخة إنجليزية بعد. الخيار الإنجليزي يظهر هنا لأنه كان في الإعدادات الأصلية، وهو معطّل حتى تُبنى الترجمة.</p>
      <div class="setting-row"><span>تصدير البيانات</span><button id="btn-export" class="btn-primary">تصدير</button></div>
      <div class="setting-row"><span>استيراد نسخة احتياطية</span><label class="btn-secondary" style="cursor:pointer">استيراد<input id="btn-import" type="file" accept=".json" hidden /></label></div>
      <div class="setting-row"><span>تقرير خطأ للإرسال</span><button id="btn-crash" class="btn-secondary">عرض</button></div>
      <div class="setting-row"><span>قدرات الجهاز</span><button id="btn-caps" class="btn-secondary">عرض</button></div>
      <div class="setting-row"><span>الإصدار</span><span class="sub" id="set-version">1.2.2</span></div>
    `;
    root.querySelector("#btn-crash").addEventListener("click", () => {
      const text = lastCrash();
      openModal("تقرير آخر خطأ", text
        ? `<pre class="crash-pre">${esc(text)}</pre><button id="crash-copy" class="btn-primary full-btn" style="margin-top:12px">نسخ التقرير</button>`
        : `<p class="sub">لا يوجد خطأ مسجّل. التطبيق يعمل بشكل سليم.</p>`, (body) => {
        const btn = body.querySelector("#crash-copy");
        if (btn) btn.addEventListener("click", () => {
          if (copyText(text)) toast("تم نسخ التقرير");
          else toast("النسخ يعمل داخل التطبيق فقط");
        });
      });
    });
    root.querySelector("#btn-caps").addEventListener("click", () => {
      if (!nativeAvailable()) {
        openModal("قدرات الجهاز", `<p class="sub">هذه نسخة المتصفح: لا يوجد جسر أصلي هنا. على الهاتف يعرض هذا الزر ما يفعّله المحرك.</p>`);
        return;
      }
      const caps = capabilities();
      const rows = [
        ["newpipe", "بحث واستخراج صوت يوتيوب"],
        ["offlineDownload", "تنزيل للاستماع دون اتصال"],
        ["ringtone", "تعيين نغمة رنين"],
        ["backgroundAudio", "استمرار التشغيل في الخلفية"],
        ["mediaSession", "أزرار التحكم في الإشعارات"],
        ["castRouter", "البث إلى شاشة خارجية"],
      ];
      openModal("قدرات الجهاز", rows.map(([k, label]) =>
        `<div class="setting-row"><span>${label}</span><b>${caps[k] ? "مفعّل" : "غير مفعّل"}</b></div>`).join(""));
    });
    if (appVersion()) {
      root.querySelector("#set-version").textContent = appVersion();
    }
    root.querySelector("#set-theme").addEventListener("change", (e) => { db.kv.theme = e.target.value; saveDb(); applyTheme(); });
    root.querySelector("#set-accent").addEventListener("change", (e) => {
      db.kv.accent = e.target.value;
      saveDb();
      applyTheme();
      renderView();
    });
    root.querySelectorAll("[data-accent]").forEach((btn) => btn.addEventListener("click", () => {
      db.kv.accent = btn.dataset.accent; saveDb(); applyTheme();
      root.querySelectorAll(".swatch").forEach((b) => b.classList.toggle("on", b === btn));
    }));
    root.querySelector("#btn-export").addEventListener("click", () => {
      const blob = new Blob([store.exportJson()], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "wavetune-backup.json";
      a.click();
    });
    root.querySelector("#btn-import").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        db = store.importJson(await file.text());
        applyTheme();
        renderView();
        toast("تم استيراد النسخة الاحتياطية بنجاح");
      } catch (_) {
        toast("ملف النسخة غير صالح");
      }
    });
  }
}

function wireShell() {
  document.querySelectorAll(".nav-item, .bnav").forEach((btn) => {
    btn.addEventListener("click", () => { view = btn.dataset.view; renderView(); });
  });
  document.getElementById("file-import").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    files.forEach((f) => {
      const url = URL.createObjectURL(f);
      const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      db.tracks.unshift({ id, title: f.name.replace(/\.[^.]+$/, ""), artist: "ملف محلي", album: "الجهاز", url, source: "local", duration: 0, lrc: "" });
      queue.unshift(id);
    });
    if (files.length) {
      saveDb();
      toast(`تم استيراد ${files.length} ملف صوتي`);
      playTrack(queue[0]);
      renderView();
    }
  });
  document.getElementById("open-now-playing").addEventListener("click", () => {
    document.getElementById("now-playing").classList.remove("hidden");
    renderNpSide();
    updateHomeFlag();
  });
  document.getElementById("np-close").addEventListener("click", () => {
    document.getElementById("now-playing").classList.add("hidden");
    updateHomeFlag();
  });
  document.getElementById("np-download").addEventListener("click", () => downloadCurrent(currentTrack()?.id));
  document.getElementById("np-ringtone").addEventListener("click", async () => {
    const tr = currentTrack();
    if (!tr) return;
    if (!nativeAvailable()) { toast("نغمة الرنين تعمل داخل تطبيق أندرويد فقط"); return; }
    if (!tr.offline || !String(tr.url || "").startsWith("file:")) {
      toast("نزّل الأغنية أولًا ثم عيّنها نغمة رنين");
      return;
    }
    const res = await makeRingtone(tr.url);
    toast(res.ok ? "تم تعيين الأغنية نغمة رنين" : `تعذّر تعيين النغمة (${res.error || "خطأ"})`);
  });
  document.getElementById("np-signal").addEventListener("click", openSignalPath);
  document.getElementById("np-sleep").addEventListener("click", openSleepTimer);
  document.getElementById("modal-close").addEventListener("click", () => {
    document.getElementById("modal-root").classList.add("hidden");
    updateHomeFlag();
  });
  window.waveHandleBack = () => {
    const modal = document.getElementById("modal-root");
    if (!modal.classList.contains("hidden")) { modal.classList.add("hidden"); updateHomeFlag(); return; }
    const np = document.getElementById("now-playing");
    if (!np.classList.contains("hidden")) { np.classList.add("hidden"); updateHomeFlag(); return; }
    if (view !== "home") { view = "home"; renderView(); }
  };
  document.getElementById("mini-play").addEventListener("click", togglePlay);
  document.getElementById("np-play").addEventListener("click", togglePlay);
  document.getElementById("mini-next").addEventListener("click", nextTrack);
  document.getElementById("np-next").addEventListener("click", nextTrack);
  document.getElementById("mini-prev").addEventListener("click", prevTrack);
  document.getElementById("np-prev").addEventListener("click", prevTrack);
  document.getElementById("mini-like").addEventListener("click", () => toggleLike(currentTrack()?.id));
  document.getElementById("np-like").addEventListener("click", () => toggleLike(currentTrack()?.id));
  document.getElementById("np-shuffle").addEventListener("click", () => { shuffle = !shuffle; syncPlayerUi(); });
  document.getElementById("np-repeat").addEventListener("click", () => {
    repeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
    syncPlayerUi();
  });
  document.getElementById("np-mode-lyrics").addEventListener("click", () => { npSideMode = "lyrics"; renderNpSide(); });
  document.getElementById("np-mode-queue").addEventListener("click", () => { npSideMode = "queue"; renderNpSide(); });
  document.getElementById("np-mode-dsp").addEventListener("click", () => { npSideMode = "dsp"; renderNpSide(); });

  const seek = document.getElementById("np-seek");
  seek.addEventListener("input", () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = (Number(seek.value) / 100) * audio.duration;
    }
  });
  audio.addEventListener("timeupdate", () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const pct = dur ? (audio.currentTime / dur) * 100 : 0;
    seek.value = String(pct);
    document.getElementById("mini-progress").style.width = `${pct}%`;
    document.getElementById("np-cur").textContent = fmtTime(audio.currentTime);
    document.getElementById("np-dur").textContent = dur ? fmtTime(dur) : "مباشر";
    if (sbSegments.length) {
      const t = audio.currentTime;
      const hit = sbSegments.find((seg) => t >= seg.segment[0] && t < seg.segment[1]);
      if (hit) audio.currentTime = hit.segment[1] + 0.2;
    }
  });
  audio.addEventListener("ended", () => {
    if (repeat === "one") { audio.currentTime = 0; audio.play(); }
    else if (repeat === "all" || currentIndex < queue.length - 1) nextTrack();
  });
  audio.addEventListener("play", syncPlayerUi);
  audio.addEventListener("pause", syncPlayerUi);
}

function restoreDspState() {
  const preset = db.kv.eqPreset && EQ_PRESETS[db.kv.eqPreset] ? db.kv.eqPreset : "flat";
  if (preset !== "flat") dsp.preset = preset;
  dsp.gains = [...(EQ_PRESETS[preset] || EQ_PRESETS.flat)];
  const autoeq = AUTOEQ_PROFILES[db.kv.autoeq || "none"];
  if (autoeq && autoeq.bands.some((v) => v !== 0)) autoeq.bands.forEach((v, i) => { dsp.gains[i] = v; });
  dsp.spatialMode = ["off", "8d", "3d"].includes(db.kv.spatial) ? db.kv.spatial : "off";
  dsp.remixMode = ["normal", "slowed", "nightcore"].includes(db.kv.remix) ? db.kv.remix : "normal";
  dsp.balance = 0;
}

(async function boot() {
  const tauriData = await store.hydrateFromTauri();
  if (tauriData) db = tauriData;
  applyTheme();
  restoreDspState();
  wireShell();
  renderView();
  syncPlayerUi();
  updateHomeFlag();
})();
