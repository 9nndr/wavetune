import re

p = '/workspace/wavetune/app/src/main/assets/www/js/main.js'
s = open(p, encoding='utf-8').read()

s = s.replace('const esc = (s = "") =>', '''const ICONS = {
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

const SOURCE_LABEL = { local: "محلي", radio: "راديو", stream: "بث", remote: "راديو" };

const esc = (s = "") =>''', 1)

s = s.replace('''  document.getElementById("mini-like").textContent = liked ? "♥" : "♡";
  document.getElementById("mini-play").textContent = audio.paused ? "▶" : "❚❚";''',
'''  setIcon(document.getElementById("mini-like"), liked ? "heartFilled" : "heart");
  document.getElementById("mini-like").classList.toggle("liked", liked);
  setIcon(document.getElementById("mini-play"), audio.paused ? "play" : "pause");''')

s = s.replace('''  document.getElementById("np-source").textContent = tr.source.toUpperCase();
  document.getElementById("np-like").textContent = liked ? "♥" : "♡";
  document.getElementById("np-play").textContent = audio.paused ? "▶" : "❚❚";
  document.getElementById("np-shuffle").classList.toggle("active", shuffle);
  document.getElementById("np-repeat").classList.toggle("active", repeat !== "off");
  document.getElementById("np-repeat").textContent = repeat === "one" ? "↻1" : "↻";''',
'''  document.getElementById("np-source").textContent = SOURCE_LABEL[tr.source] || "بث";
  setIcon(document.getElementById("np-like"), liked ? "heartFilled" : "heart");
  document.getElementById("np-like").classList.toggle("liked", liked);
  setIcon(document.getElementById("np-play"), audio.paused ? "play" : "pause");
  document.getElementById("np-shuffle").classList.toggle("active", shuffle);
  const rep = document.getElementById("np-repeat");
  rep.classList.toggle("active", repeat !== "off");
  setIcon(rep, repeat === "one" ? "repeatOne" : "repeat");
  rep.classList.toggle("repeat-one", repeat === "one");''')

s = s.replace('''        <div class="sub">${esc(tr.artist)} · ${esc(tr.source)}</div>
      </div>
      <button class="icon-btn" data-like="${esc(tr.id)}">${liked ? "♥" : "♡"}</button>''',
'''        <div class="sub">${esc(tr.artist)} · ${esc(SOURCE_LABEL[tr.source] || tr.source)}</div>
      </div>
      <button class="icon-btn ${liked ? "liked" : ""}" data-like="${esc(tr.id)}">${liked ? ICONS.heartFilled : ICONS.heart}</button>''')

s = s.replace('''      btn.textContent = db.likes.includes(btn.dataset.like) ? "♥" : "♡";''',
'''      const on = db.likes.includes(btn.dataset.like);
      btn.innerHTML = on ? ICONS.heartFilled : ICONS.heart;
      btn.classList.toggle("liked", on);''')

pairs = [
    ('openModal("Signal Path — مسار الصوت"', 'openModal("مسار الصوت"'),
    ('<span>Sample Rate</span>', '<span>معدل العينة</span>'),
    ('<span>Engine State</span>', '<span>حالة المحرك</span>'),
    ('<span>15-Band EQ Preset</span>', '<span>معادل 15 تردد</span>'),
    ('<span>Spatial Mode</span>', '<span>الوضع المكاني</span>'),
    ('<span>Remix / Speed</span>', '<span>السرعة والتأثير</span>'),
    ('<div class="section-title">Remix / Speed</div>', '<div class="section-title">السرعة والتأثير</div>'),
    ('<div class="section-title">الصوت المكاني (Spatial Audio)</div>', '<div class="section-title">الصوت المكاني</div>'),
    ('["slowed", "Slowed + Reverb"]', '["slowed", "مبطّأ + صدى"]'),
    ('["nightcore", "Nightcore 1.25x"]', '["nightcore", "سريع ١.٢٥×"]'),
    ('["normal", "1.0x عادي"]', '["normal", "عادي"]'),
    ('["8d", "8D Audio"]', '["8d", "دوران 8D"]'),
    ('["3d", "3D Sound"]', '["3d", "مجسم 3D"]'),
    ('<span>Stereo Balance</span>', '<span>التوازن بين السماعتين</span>'),
    ('<div class="section-title">Daily Mixes / قوائمك</div>', '<div class="section-title">قوائمك اليومية</div>'),
    ('album: "Radio Browser"', 'album: "الراديو المباشر"'),
    ('artist: "Local File", album: "Device"', 'artist: "ملف محلي", album: "من الجهاز"'),
    ('<button id="btn-sig" class="btn-secondary">Signal Path</button>', '<button id="btn-sig" class="btn-secondary">مسار الصوت</button>'),
    ('"تعذر تشغيل البث مباشرة — جرّب ملفًا صوتيًا محليًا أو محطة أخرى"', '"تعذّر تشغيل البث — جرّب ملفًا من جهازك أو محطة أخرى"'),
]
for a, b in pairs:
    if a not in s:
        print('MISS:', a[:60])
    s = s.replace(a, b)

open(p, 'w', encoding='utf-8').write(s)

pat = re.compile('[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]')
print('emoji left in main.js:', ''.join(sorted(set(pat.findall(s)))) or 'none')
print('ICONS added:', 'const ICONS' in s)
