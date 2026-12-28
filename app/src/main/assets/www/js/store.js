const LS_KEY = "wavetune_data_v1";

function nativeAndroid() { return window.WaveAndroid || null; }
function nativeTauri() { return (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) ? window.__TAURI_INTERNALS__.invoke : null; }

function defaultState() {
  return {
    kv: {
      theme: "dark",
      accent: "#8b5cf6",
      lang: "ar",
      autoplay: "true",
      eqPreset: "flat",
      spatial: "off",
      remix: "normal",
    },
    tracks: [
      {
        id: "radio-1",
        title: "Groove Salad (Ambient)",
        artist: "SomaFM Radio",
        album: "Live Stream",
        url: "https://ice1.somafm.com/groovesalad-128-mp3",
        source: "radio",
        duration: 0,
        lrc: "[00:00.00]♪ Groove Salad Live Stream\n[00:12.00]اضغط زر الصوت لتفعيل معادل 15 تردد\n[00:25.00]جرّب وضع 8D أو 3D مع السماعات\n[00:40.00]يمكنك أيضًا استيراد ملفات MP3 / FLAC من جهازك",
      },
      {
        id: "radio-2",
        title: "Drone Zone (Deep Chill)",
        artist: "SomaFM Radio",
        album: "Live Stream",
        url: "https://ice1.somafm.com/dronezone-128-mp3",
        source: "radio",
        duration: 0,
        lrc: "[00:00.00]♪ Drone Zone Atmospheric Stream\n[00:15.00]بث مباشر بدون إعلانات\n[00:30.00]يدعم مؤقت النوم مع خفض تدريجي للصوت",
      },
      {
        id: "radio-3",
        title: "Lush (Vocal Electronica)",
        artist: "SomaFM Radio",
        album: "Live Stream",
        url: "https://ice1.somafm.com/lush-128-mp3",
        source: "radio",
        duration: 0,
        lrc: "[00:00.00]♪ Lush Live Stream\n[00:20.00]متوافق مع جميع ميزات WaveTune",
      },
    ],
    playlists: [
      { id: "pl-chill", name: "Focus & Chill", trackIds: ["radio-1", "radio-2"] },
      { id: "pl-night", name: "Late Night Drives", trackIds: ["radio-3", "radio-1"] },
    ],
    likes: ["radio-1"],
    history: [],
    stats: { plays: 0, seconds: 0, byTrack: {} },
  };
}

function readAll() {
  try {
    const a = nativeAndroid();
    if (a) {
      const raw = a.kvGet("app_state");
      if (raw) return JSON.parse(raw);
    }
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return defaultState();
}

function writeAll(data) {
  const json = JSON.stringify(data);
  localStorage.setItem(LS_KEY, json);
  const a = nativeAndroid();
  if (a) a.kvSet("app_state", json);
  const t = nativeTauri();
  if (t) t("db_kv_set", { key: "app_state", value: json }).catch(() => {});
}

export const store = {
  load: readAll,
  save: writeAll,
  async hydrateFromTauri() {
    const t = nativeTauri();
    if (!t) return null;
    try {
      const raw = await t("db_kv_get", { key: "app_state" });
      if (raw) {
        localStorage.setItem(LS_KEY, raw);
        return JSON.parse(raw);
      }
    } catch (_) {}
    return null;
  },
  exportJson() {
    return JSON.stringify(readAll(), null, 2);
  },
  importJson(raw) {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.kv) {
      throw new Error("Invalid WaveTune backup file");
    }
    writeAll(parsed);
    return parsed;
  },
  // Native hooks (fetched via Gradle/Cargo at GitHub Actions compile time)
  async streamSearch(query) {
    const a = nativeAndroid();
    if (a?.streamSearch) return JSON.parse(a.streamSearch(query) || "[]");
    return [];
  },
  async streamResolve(pageUrl) {
    const a = nativeAndroid();
    if (a?.streamResolve) return a.streamResolve(pageUrl) || "";
    return pageUrl;
  },
  downloadOffline(url, title) {
    const a = nativeAndroid();
    if (a?.downloadOffline) return Boolean(a.downloadOffline(url, title));
    return false;
  },
  setRingtone(filePath) {
    const a = nativeAndroid();
    if (a?.setRingtone) return Boolean(a.setRingtone(filePath));
    return false;
  },
  async fetchRemoteJson(url) {
    const t = nativeTauri();
    if (t) return JSON.parse(await t("fetch_remote_json", { url }));
    const res = await fetch(url);
    return res.json();
  },
};
