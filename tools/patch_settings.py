import re

base = '/workspace/wavetune/app/src/main/assets/www/'
p = base + 'js/main.js'
s = open(p, encoding='utf-8').read()

# ---------- settings view: themed selects, accent swatches, version + crash report ----------
old_settings = s[s.index('  if (view === "settings") {'):s.index('function wireShell() {')]
new_settings = '''  if (view === "settings") {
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

'''
s = s.replace(old_settings, new_settings)

# ---------- keep the shell's back button in sync ----------
s = s.replace('''function renderView() {''', '''function renderView() {
  store.setAtHome(view === "home");''', 1)

# ---------- back handler for the native side ----------
s = s.replace('''function wireShell() {''', '''window.waveHandleBack = () => {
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

function wireShell() {''', 1)

open(p, 'w', encoding='utf-8').write(s)
print('settings replaced:', 'swatch' in s, '| back handler:', 'waveHandleBack' in s)

# ---------- store.js bridge additions ----------
q = base + 'js/store.js'
t = open(q, encoding='utf-8').read()
t = t.replace('''  importJson(raw) {''', '''  setAtHome(flag) {
    const a = nativeAndroid();
    if (a && a.setAtHome) a.setAtHome(Boolean(flag));
  },
  lastCrash() {
    const a = nativeAndroid();
    return a && a.lastCrash ? (a.lastCrash() || "") : "";
  },
  copyText(text) {
    const a = nativeAndroid();
    if (a && a.copyText) return a.copyText(String(text));
    try { navigator.clipboard?.writeText(String(text)); } catch (_) {}
  },
  appVersion() {
    const a = nativeAndroid();
    return a && a.appVersion ? (a.appVersion() || "1.0.0") : "1.0.0";
  },
  importJson(raw) {''')
open(q, 'w', encoding='utf-8').write(t)
print('store patched:', 'appVersion' in t)
