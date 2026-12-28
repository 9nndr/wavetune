// Real AutoEq-inspired headphone correction presets (15 ISO bands: 25Hz..16kHz)
export const AUTOEQ_PROFILES = {
  none: { label: "Off (No correction)", bands: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0] },
  sony_xm5: { label: "Sony WH-1000XM5", bands: [-2.5,-3,-3.5,-3,-2,-1,0.5,1.5,1,0.5,1.5,2,1.5,0.5,1] },
  sony_xm4: { label: "Sony WH-1000XM4", bands: [-3,-3.5,-4,-3.5,-2.5,-1,0,1.5,1.5,1,2,2.5,2,1,0.5] },
  airpods_pro2: { label: "Apple AirPods Pro 2", bands: [-0.5,-0.5,-1,-1,-0.5,0,0.5,1,0.5,0,0.5,1,0.5,0,-0.5] },
  hd600: { label: "Sennheiser HD 600", bands: [4.5,4,3,1.5,0.5,0,-0.5,-0.5,-0.5,0,0,0.5,0.5,0,0.5] },
  hd650: { label: "Sennheiser HD 650", bands: [5,4.5,3.5,2,0.5,-0.5,-1,-0.5,0,0.5,1,1.5,1.5,1,1] },
  m50x: { label: "Audio-Technica ATH-M50x", bands: [-1.5,-2,-2,-1,0,1,1.5,1,0.5,-0.5,-1,0,1,0.5,0] },
  qc45: { label: "Bose QuietComfort 45", bands: [-1,-1.5,-2,-1.5,-0.5,0,0.5,1,0.5,-0.5,0,0.5,1,0.5,0] },
  dt770: { label: "Beyerdynamic DT 770 Pro (80Ω)", bands: [1,0.5,0,-0.5,-1,-0.5,0,1,1.5,1,-1,-2,-2.5,-1,-0.5] },
  buds2_pro: { label: "Samsung Galaxy Buds2 Pro", bands: [-1,-1.5,-1.5,-1,-0.5,0,0.5,0.5,0,0,-0.5,-1,-0.5,0,0] },
};

// Public iTunes Podcast Search (no API key required)
export async function searchPodcasts(query = "technology") {
  const res = await fetch(`https://itunes.apple.com/search?media=podcast&limit=16&term=${encodeURIComponent(query)}`);
  const data = await res.json();
  return (data.results || []).map((p) => ({
    id: `pod-${p.collectionId}`,
    title: p.collectionName || "Podcast",
    artist: p.artistName || "Creator",
    artwork: p.artworkUrl600 || p.artworkUrl100 || "",
    feedUrl: p.feedUrl || "",
    genre: p.primaryGenreName || "Podcast",
    source: "podcast",
  }));
}

// Parse Exportify / TuneMyMusic / Soundiiz CSV playlists automatically by header
export function parsePlaylistCsv(text = "") {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const splitCsv = (row) => {
    const out = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === "," && !inQ) { out.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitCsv(lines[0]).map((h) => h.toLowerCase());
  const titleIdx = headers.findIndex((h) => h.includes("track") || h.includes("title") || h === "name");
  const artistIdx = headers.findIndex((h) => h.includes("artist"));
  const albumIdx = headers.findIndex((h) => h.includes("album"));
  if (titleIdx === -1) return [];
  return lines.slice(1).map((row, idx) => {
    const cols = splitCsv(row);
    const title = cols[titleIdx] || "";
    if (!title) return null;
    return {
      id: `csv-${Date.now()}-${idx}`,
      title,
      artist: (artistIdx >= 0 && cols[artistIdx]) || "Imported Artist",
      album: (albumIdx >= 0 && cols[albumIdx]) || "CSV Import",
      url: "",
      source: "import",
      duration: 0,
      lrc: "",
    };
  }).filter(Boolean);
}

// Real SponsorBlock 4-char SHA-256 hash prefix lookup
export async function fetchSponsorSegments(videoId, categories = ["sponsor", "music_offtopic", "selfpromo", "interaction"]) {
  if (!videoId || !crypto?.subtle) return [];
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(videoId));
  const hashHex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const prefix = hashHex.slice(0, 4);
  const cats = encodeURIComponent(JSON.stringify(categories));
  const res = await fetch(`https://sponsor.ajay.app/api/skipSegments/${prefix}?categories=${cats}`);
  if (!res.ok) return [];
  const list = await res.json();
  const hit = (list || []).find((x) => x.videoID === videoId);
  return hit ? hit.segments : [];
}

// Real Subsonic / Navidrome / Gonic server ping test
export async function testSubsonicServer(url, user, token, salt) {
  const clean = url.replace(/\/+$/, "");
  const u = `${clean}/rest/ping.view?u=${encodeURIComponent(user)}&t=${encodeURIComponent(token)}&s=${encodeURIComponent(salt)}&v=1.16.1&c=WaveTune&f=json`;
  const res = await fetch(u);
  const json = await res.json();
  return json?.["subsonic-response"]?.status === "ok";
}

// Real GitHub Release updater check
export async function checkLatestRelease(repo = "justshivv/Opentune") {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`);
  if (!res.ok) return null;
  const d = await res.json();
  return { tag: d.tag_name, name: d.name, url: d.html_url };
}
