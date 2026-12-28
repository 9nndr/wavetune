import { store } from "./store.js";
import { WaveDspEngine, ISO_BANDS, EQ_PRESETS } from "./dsp.js";

const audio = document.getElementById("audio-el");
const dsp = new WaveDspEngine(audio);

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
let vizRaf = null;

const ICONS = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="7.6" y="5.5" width="3.4" height="13" rx="1.2"/><rect x="13" y="5.5" width="3.4" height="13" rx="1.2"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-9.3A4 4 0 0 1 12 8a4 4 0 0 1 7 2.7C19 15.6 12 20 12 20z"/></svg>',
  heartFilled: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-9.3A4 4 0 0 1 12 8a4 4 0 0 1 7 2.7C19 15.6 12 20 12 20z" fill="currentColor"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M18 6v12L8 12z"/><path d="M6 6v12"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M6 6v12l10-6z"/><path d="M18 6v12"/></svg>',
  repeat: '<svg viewBox="0 0 24 24"><path d="M4 12V9a3 3 0 0 1 3-3h11"/><path d="M15.5 3.5 18 6l-2.5 2.5"/><path d="M20 12v3a3 3 0 0 1-3 3H6"/><path d="M8.5 20.5 6 18l2.5-2.5"/></svg>',
  repeatOne: '<svg viewBox="0 0 24 24"><path d="M4 12V9a3 3 0 0 1 3-3h11"/><path d="M15.5 3.5 18 6l-2.5 2.5"/><path d="M20 12v3a3 3 0 0 1-3 3H6"/><path d="M8.5 20.5 6 18l2.5-2.5"/></svg>',
};
const setIcon = (el, name) => { if (el) el.innerHTML = ICONS[name] || ""; };

const PRESET_LABEL = { flat: "مسطّح", bass: "باس", vocal: "غناء", rock: "روك", electronic: "إلكتروني", clarity: "نقاء" };
const SOURCE_LABEL = { local: "محلي", radio: "راديو", stream: "بث", remote: "راديو" };

const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtTime = (sec) => {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

function toast(msg) {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}

function getTrack(id) {
  return db.tracks.find((t) => t.id === id) || radioResults.find((t) => t.id === id) || null;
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
  setIcon(document.getElementById("mini-like"), liked ? "heartFilled" : "heart");
  document.getElementById("mini-like").classList.toggle("liked", liked);
  setIcon(document.getElementById("mini-play"), audio.paused ? "play" : "pause");

  document.getElementById("np-cover").textContent = letter;
  document.getElementById("np-title").textContent = tr.title;
  document.getElementById("np-artist").textContent = tr.artist;
  document.getElementById("np-source").textContent = SOURCE_LABEL[tr.source] || "بث";
  setIcon(document.getElementById("np-like"), liked ? "heartFilled" : "heart");
  document.getElementById("np-like").classList.toggle("liked", liked);
  setIcon(document.getElementById("np-play"), audio.paused ? "play" : "pause");
  document.getElementById("np-shuffle").classList.toggle("active", shuffle);
  const rep = document.getElementById("np-repeat");
  rep.classList.toggle("active", repeat !== "off");
  setIcon(rep, repeat === "one" ? "repeatOne" : "repeat");
  rep.classList.toggle("repeat-one", repeat === "one");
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

  dsp.ensureInit();
  audio.src = tr.url;
  try {
    await audio.play();
  } catch (e) {
    toast("تعذّر تشغيل البث — جرّب ملفًا من جهازك أو محطة أخرى");
  }

  if (addToHistory) {
    db.history.unshift({ id: tr.id, title: tr.title, artist: tr.artist, ts: Date.now() });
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
  playTrack(queue[currentIndex]);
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
    <div class="setting-row"><span>حالة المحرك</span><b>${esc(r.state)}</b></div>
    <div class="setting-row"><span>معادل 15 تردد</span><b>${esc(r.eqPreset)} (${r.bandsActive} active)</b></div>
    <div class="setting-row"><span>الوضع المكاني</span><b>${esc(r.spatial.toUpperCase())}</b></div>
    <div class="setting-row"><span>السرعة والتأثير</span><b>${esc(r.remix)} (${esc(r.speed)})</b></div>
  `);
}

function openSleepTimer() {
  openModal("مؤقت النوم (Sleep Timer)", `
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

function renderTrackRow(tr) {
  const liked = db.likes.includes(tr.id);
  return `
    <div class="track-row" data-play="${esc(tr.id)}">
      <div class="cover-box sm">${esc((tr.title[0] || "W").toUpperCase())}</div>
      <div class="meta">
        <div class="title">${esc(tr.title)}</div>
        <div class="sub">${esc(tr.artist)} · ${esc(SOURCE_LABEL[tr.source] || tr.source)}</div>
      </div>
      <button class="icon-btn ${liked ? "liked" : ""}" data-like="${esc(tr.id)}">${liked ? ICONS.heartFilled : ICONS.heart}</button>
    </div>
  `;
}

function wireTrackRows(container) {
  container.querySelectorAll("[data-play]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.dataset.like) return;
      playTrack(el.dataset.play);
    });
  });
  container.querySelectorAll("[data-like]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLike(btn.dataset.like);
      const on = db.likes.includes(btn.dataset.like);
      btn.innerHTML = on ? ICONS.heartFilled : ICONS.heart;
      btn.classList.toggle("liked", on);
    });
  });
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

function renderDspPanel(container) {
  container.innerHTML = `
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
      ${[["off", "عادي"], ["8d", "دوران 8D"], ["3d", "مجسم 3D"]].map(([m, label]) => `<button class="chip-btn ${dsp.spatialMode === m ? "btn-primary" : ""}" data-spatial="${m}">${label}</button>`).join("")}
    </div>
    <div class="section-title">السرعة والتأثير</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      ${[["normal", "عادي"], ["slowed", "مبطّأ + صدى"], ["nightcore", "سريع ١.٢٥×"]].map(([m, label]) => `<button class="chip-btn ${dsp.remixMode === m ? "btn-primary" : ""}" data-remix="${m}">${label}</button>`).join("")}
    </div>
    <div class="setting-row" style="margin-top:14px">
      <span>التوازن بين السماعتين</span>
      <input id="dsp-bal" type="range" min="-1" max="1" step="0.05" value="${dsp.balance}" />
    </div>
  `;
  container.querySelectorAll("[data-preset]").forEach((btn) => btn.addEventListener("click", () => {
    dsp.ensureInit();
    dsp.applyPreset(btn.dataset.preset);
    db.kv.eqPreset = btn.dataset.preset;
    saveDb();
    renderDspPanel(container);
    toast(`Preset: ${btn.dataset.preset}`);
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
      artist: `${s.country || "Global"} · ${s.bitrate || 128} kbps`,
      album: "الراديو المباشر",
      url: s.url_resolved,
      source: "radio",
      duration: 0,
      lrc: `[00:00.00]◉ ${s.name.trim()}\n[00:15.00]بث مباشر عبر Radio Browser`,
    }));
  } catch (_) {
    radioResults = [];
  }
  return radioResults;
}

function renderView() {
  store.setAtHome(view === "home");
  const root = document.getElementById("view-root");
  document.querySelectorAll(".nav-item, .bnav").forEach((b) => b.classList.toggle("active", b.dataset.view === view));

  if (view === "home") {
    root.innerHTML = `
      <div class="page-head">
        <div>
          <h1>مرحبًا بك في WaveTune</h1>
          <p class="sub">نسخة مبنية من الصفر بالكامل — صوت، EQ 15 تردد، 8D/3D، راديو مباشر، كلمات متزامنة</p>
        </div>
        <button id="home-open-np" class="btn-primary">المشغل الكامل</button>
      </div>
      <div class="mood-row">
        ${["Chill", "Focus", "Ambient", "Arabic", "Electronic", "Lo-Fi"].map((m) => `<button class="chip-btn" data-mood="${m}">${m}</button>`).join("")}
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
    root.innerHTML = `
      <div class="page-head"><h1>بحث موحّد</h1></div>
      <input id="search-box" class="input-box" placeholder="ابحث في مكتبتك أو اضغط Enter للبحث في الراديو المباشر..." />
      <div id="search-results">${db.tracks.map(renderTrackRow).join("")}</div>
    `;
    const box = root.querySelector("#search-box");
    const res = root.querySelector("#search-results");
    box.addEventListener("input", () => {
      const q = box.value.trim().toLowerCase();
      res.innerHTML = db.tracks.filter((t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q)).map(renderTrackRow).join("");
      wireTrackRows(res);
    });
    box.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && box.value.trim()) {
        res.innerHTML = `<p class="sub">جاري البحث في 50,000+ محطة راديو...</p>`;
        const items = await searchRadio(box.value.trim());
        res.innerHTML = items.length ? items.map(renderTrackRow).join("") : `<p class="sub">لا توجد نتائج.</p>`;
        wireTrackRows(res);
      }
    });
    wireTrackRows(res);
    return;
  }

  if (view === "radio") {
    root.innerHTML = `
      <div class="page-head"><h1>الراديو المباشر (50,000+ محطة)</h1></div>
      <div style="display:flex;gap:8px;margin-bottom:14px">
        <input id="rb-q" class="input-box" style="margin:0" placeholder="ابحث بالاسم أو الدولة أو النوع (مثال: arabic, jazz, lofi)" />
        <button id="rb-go" class="btn-primary">بحث</button>
      </div>
      <div id="rb-list">${(radioResults.length ? radioResults : db.tracks.filter((t) => t.source === "radio")).map(renderTrackRow).join("")}</div>
    `;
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
    root.innerHTML = `
      <div class="page-head">
        <h1>المكتبة</h1>
        <button id="new-pl-btn" class="btn-primary">＋ قائمة تشغيل</button>
      </div>
      <div class="section-title">المفضلة (${likedTracks.length})</div>
      <div>${likedTracks.length ? likedTracks.map(renderTrackRow).join("") : `<p class="sub">لا توجد أغاني مفضلة بعد.</p>`}</div>
      <div class="section-title">السجل الأخير (${db.history.length})</div>
      <div>${db.history.slice(0, 12).map((h) => `<div class="track-row" data-play="${esc(h.id)}"><div class="meta"><div class="title">${esc(h.title)}</div><div class="sub">${esc(h.artist)}</div></div></div>`).join("")}</div>
    `;
    wireTrackRows(root);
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
        <div style="font-size:13px;opacity:.85">WaveTune Wrapped</div>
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
    const accents = ["#8b5cf6", "#22d3ee", "#10b981", "#f59e0b", "#ef4444", "#ec4899"];
    const sel = (id, opts, cur) => `
      <div class="select-wrap">
        <select id="${id}">
          ${opts.map(([v, l]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${l}</option>`).join("")}
        </select>
      </div>`;
    root.innerHTML = `
      <div class="page-head"><h1>الإعدادات والنسخ الاحتياطي</h1></div>
      <div class="setting-row"><span>المظهر</span>
        ${sel("set-theme", [["dark", "داكن"], ["amoled", "أسود AMOLED"], ["light", "فاتح"]], db.kv.theme)}
      </div>
      <div class="setting-row col"><span>اللون الرئيسي</span>
        <div class="swatches">
          ${accents.map((c) => `<button class="swatch ${c === (db.kv.accent || "#8b5cf6") ? "active" : ""}" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join("")}
        </div>
      </div>
      <div class="setting-row"><span>اللغة</span>
        ${sel("set-lang", [["ar", "العربية"], ["en", "الإنجليزية"]], db.kv.lang)}
      </div>
      <div class="setting-row"><span>تصدير بياناتك (JSON)</span><button id="btn-export" class="btn-primary">تصدير</button></div>
      <div class="setting-row"><span>استيراد نسخة احتياطية</span><label class="btn-secondary" style="cursor:pointer">استيراد<input id="btn-import" type="file" accept=".json" hidden /></label></div>
      <div class="setting-row"><span>تقرير خطأ للإرسال</span><button id="btn-crash" class="btn-secondary">عرض</button></div>
      <div class="setting-row"><span>الإصدار</span><span class="sub">${esc(store.appVersion())}</span></div>
    `;
    root.querySelector("#set-theme").addEventListener("change", (e) => { db.kv.theme = e.target.value; saveDb(); applyTheme(); });
    root.querySelector("#set-lang").addEventListener("change", (e) => { db.kv.lang = e.target.value; saveDb(); applyTheme(); });
    root.querySelectorAll(".swatch").forEach((btn) => btn.addEventListener("click", () => {
      db.kv.accent = btn.dataset.color;
      saveDb();
      applyTheme();
      root.querySelectorAll(".swatch").forEach((el) => el.classList.toggle("active", el === btn));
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
        toast("تم استيراد النسخة الاحتياطية");
      } catch (_) {
        toast("ملف النسخة غير صالح");
      }
    });
    root.querySelector("#btn-crash").addEventListener("click", () => {
      const text = store.lastCrash();
      if (!text) {
        openModal("تقرير الخطأ", '<div class="sub" style="padding:8px 0">مفيش أخطاء مسجلة.</div>');
        return;
      }
      openModal("تقرير الخطأ", `
        <div class="sub" style="margin-bottom:10px">انسخ النص ده وابعتهولنا عشان نعرف المشكلة فين.</div>
        <pre class="crash-box">${esc(text)}</pre>
        <button id="crash-copy" class="btn-primary" style="width:100%;margin-top:10px">نسخ التقرير</button>
      `, (body) => {
        body.querySelector("#crash-copy").addEventListener("click", () => {
          store.copyText(text);
          toast("تم نسخ التقرير");
        });
      });
    });
  }
}

window.waveHandleBack = () => {
  if (!document.getElementById("modal-root").classList.contains("hidden")) {
    document.getElementById("modal-root").classList.add("hidden");
    return;
  }
  if (!document.getElementById("now-playing").classList.contains("hidden")) {
    document.getElementById("now-playing").classList.add("hidden");
    return;
  }
  if (view !== "home") {
    view = "home";
    renderView();
  }
};

function wireShell() {
  document.querySelectorAll(".nav-item, .bnav").forEach((btn) => {
    btn.addEventListener("click", () => { view = btn.dataset.view; renderView(); });
  });
  document.getElementById("file-import").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    files.forEach((f) => {
      const url = URL.createObjectURL(f);
      const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      db.tracks.unshift({ id, title: f.name.replace(/\.[^.]+$/, ""), artist: "ملف محلي", album: "من الجهاز", url, source: "local", duration: 0, lrc: "" });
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
  });
  document.getElementById("np-close").addEventListener("click", () => document.getElementById("now-playing").classList.add("hidden"));
  document.getElementById("np-signal").addEventListener("click", openSignalPath);
  document.getElementById("np-sleep").addEventListener("click", openSleepTimer);
  document.getElementById("modal-close").addEventListener("click", () => document.getElementById("modal-root").classList.add("hidden"));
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
    document.getElementById("np-dur").textContent = dur ? fmtTime(dur) : "LIVE";
  });
  audio.addEventListener("ended", () => {
    if (repeat === "one") { audio.currentTime = 0; audio.play(); }
    else if (repeat === "all" || currentIndex < queue.length - 1) nextTrack();
  });
  audio.addEventListener("play", syncPlayerUi);
  audio.addEventListener("pause", syncPlayerUi);
}

(async function boot() {
  const tauriData = await store.hydrateFromTauri();
  if (tauriData) db = tauriData;
  applyTheme();
  wireShell();
  renderView();
  syncPlayerUi();
})();
