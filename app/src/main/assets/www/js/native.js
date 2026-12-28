// Bridge to the Android shell (window.WaveAndroid).
// Every slow native call is asynchronous: the shell answers on window.__waveNativeCb(id, json).
const pending = new Map();
let seq = 0;

export function nativeAvailable() {
  return !!(window.WaveAndroid && typeof window.WaveAndroid.streamSearchAsync === "function");
}

window.__waveNativeCb = function (id, payload) {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  clearTimeout(entry.timer);
  let data = payload;
  if (typeof payload === "string") {
    try { data = JSON.parse(payload); } catch (_) { data = payload; }
  }
  entry.resolve(data);
};

function call(method, args = [], timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    if (!nativeAvailable() || typeof window.WaveAndroid[method] !== "function") {
      reject(new Error("native-unavailable"));
      return;
    }
    const id = `cb-${Date.now()}-${++seq}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("native-timeout"));
    }, timeoutMs);
    pending.set(id, { resolve, timer });
    try {
      window.WaveAndroid[method](...args, id);
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(e);
    }
  });
}

export async function searchYouTube(query) {
  const res = await call("streamSearchAsync", [query], 60000);
  const items = Array.isArray(res?.items) ? res.items : [];
  return { ok: !!res?.ok && items.length > 0, empty: !!res?.ok && items.length === 0, error: res?.error || "", items };
}

export async function resolveStream(pageUrl) {
  const res = await call("streamResolveAsync", [pageUrl], 60000);
  return { ok: !!res?.ok && !!res.url, url: res?.url || "", error: res?.error || "" };
}

export async function downloadTrack(url, title) {
  const res = await call("downloadOfflineAsync", [url, title], 60000);
  return { ok: !!res?.ok, path: res?.path || "", error: res?.error || "" };
}

export async function makeRingtone(path) {
  const res = await call("setRingtoneAsync", [path], 30000);
  return { ok: !!res?.ok, error: res?.error || "" };
}

export function capabilities() {
  try {
    return JSON.parse(window.WaveAndroid?.engineCapabilities?.() || "{}");
  } catch (_) {
    return {};
  }
}

export function appVersion() {
  try { return window.WaveAndroid?.appVersion?.() || ""; } catch (_) { return ""; }
}

export function lastCrash() {
  try { return window.WaveAndroid?.lastCrash?.() || ""; } catch (_) { return ""; }
}

export function copyText(text) {
  try { window.WaveAndroid?.copyText?.(text); return true; } catch (_) { return false; }
}

export function openUrl(url) {
  try { window.WaveAndroid?.openUrl?.(url); return true; } catch (_) { return false; }
}

export function setAtHome(flag) {
  try { window.WaveAndroid?.setAtHome?.(!!flag); } catch (_) {}
}
