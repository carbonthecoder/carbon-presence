// Normalization, ad filtering, audio/video classification, and privacy sanitization

const AD_EXACT_TITLES = new Set([
  "advertisement",
  "audio ad",
  "spotify",
  "spotify free",
  "spotify premium",
  "sponsored",
  "commercial",
  "a site is playing media",
  "incognito tab",
  "inprivate tab",
  "private browsing",
]);
const AD_EXACT_ARTISTS = new Set(["spotify", "advertisement", "audio ad", "sponsored", "incognito tab", "inprivate tab", "private browsing"]);
const AD_SUBSTRINGS = [
  "advertisement",
  "audio ad",
  "spotify free",
  "get spotify premium",
  "try spotify premium",
  "watch this short video",
  "a site is playing media",
  "incognito tab",
  "inprivate tab",
];

const MUSIC_PACKAGES = [
  "spotify",
  "metrolist",
  "youtube.music",
  "youtube music",
  "music.youtube",
  "apple.music",
  "musicolet",
  "oto",
  "poweramp",
  "tidal",
  "soundcloud",
  "jiosaavn",
  "gaana",
  "wynk",
  "deezer",
  "amazon.mp3",
  "foobar",
  "aimp",
  "retro",
];

const VIDEO_PACKAGES = [
  "netflix",
  "primevideo",
  "prime video",
  "amazon.avod",
  "hotstar",
  "jiohotstar",
  "jiocinema",
  "crunchyroll",
  "stremio",
  "plex",
  "jellyfin",
  "kodi",
  "vlc",
  "mpv",
  "mxtech",
  "mx player",
  "smarttube",
  "youtube",
  "twitch",
  "bilibili",
  "apple tv",
  "apple.tv",
  "disney",
  "hulu",
  "hbomax",
  "sonyliv",
  "zee5",
  "aha",
  "voot",
  "peacock",
  "paramount",
];

const IGNORED_MEDIA_PACKAGES = [
  "incallui",
  "telecom",
  "dialer",
  "whatsapp",
  "telegram",
  "signal",
  "deskclock",
  "clock",
  "phone",
];

const SENSITIVE_APP_RE = /\b(whatsapp|telegram|signal|messenger|messages|phone|dialer|contacts|1password|bitwarden|keepass|authy|authenticator|paytm|phonepe|gpay|google pay|hdfc|icici|sbi|axis|kotak|incognito|inprivate|private browsing|tor browser)\b/i;
const SENSITIVE_TEXT_RE = /(ghp_[A-Za-z0-9]{10,}|wsk__[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{12,}|-----BEGIN .*PRIVATE KEY-----|\.env\.local|password\s*[:=])/i;

export function normalizeMusicText(str = "") {
  if (!str) return "";
  return String(str)
    .toLowerCase()
    .replace(/\s*\(with [^)]*\)/gi, "")
    .replace(/\s*\(feat\.? [^)]*\)/gi, "")
    .replace(/\s*\[[^\]]*\]/g, "")
    .replace(/\s*-\s*(remaster(ed)?|deluxe|bonus|single|radio edit|version).*$/gi, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanPrimaryArtist(artist = "") {
  return String(artist || "")
    .split(";")[0]
    .split(",")[0]
    .split(" feat.")[0]
    .split(" ft.")[0]
    .trim();
}

export function trackLookupKey(title = "", artist = "") {
  return `${normalizeMusicText(cleanPrimaryArtist(artist))}:${normalizeMusicText(title)}`;
}

export function isMusicAd(title, artist = "", durationMs = 0) {
  if (!title) return true;
  const t = String(title).toLowerCase().trim();
  const a = String(artist || "").toLowerCase().trim();
  if (!t || t === "unknown") return true;
  if (t === "mohammed ibrahim" || t.includes("portfolio")) return true;
  if (typeof durationMs === "number" && durationMs > 0 && durationMs <= 36000) return true;
  if (a && t === a && (!durationMs || durationMs <= 90000)) return true;
  if ((!a || a === "unknown artist") && durationMs && durationMs < 60000) return true;
  if (AD_EXACT_TITLES.has(t) || AD_EXACT_ARTISTS.has(a)) return true;
  if (
    AD_SUBSTRINGS.some((sub) => t.includes(sub)) ||
    t.startsWith("ad:") ||
    t.startsWith("sponsored ") ||
    a.startsWith("advertisement")
  ) {
    return true;
  }
  return false;
}

export function hasMetScrobbleThreshold(listenedMs, durationMs) {
  if (typeof listenedMs !== "number" || !Number.isFinite(listenedMs) || listenedMs <= 0) {
    return false;
  }
  const safeDur = typeof durationMs === "number" && durationMs > 30000 ? durationMs : 180000;
  // Strictly require real accumulated wall-clock listening (>= 85% of song, or within 15s of end)
  const minListen = Math.max(30000, Math.min(Math.floor(safeDur * 0.85), safeDur - 15000));
  return listenedMs >= minListen;
}

export function classifyMedia(media, device = "") {
  if (!media || !media.title) return "ignored";
  if (media.isAd || media.is_ad) return "ignored";

  const pkg = String(media.app || media.package || media.packageName || media.sourceApp || "").toLowerCase();
  const title = String(media.title || "");
  const artist = String(media.artist || "");
  const dur = Number(media.durationMs ?? media.duration_ms ?? 0);

  if (SENSITIVE_TEXT_RE.test(title) || SENSITIVE_TEXT_RE.test(artist)) return "ignored";
  if (IGNORED_MEDIA_PACKAGES.some((p) => pkg.includes(p))) return "ignored";
  if (media.kind === "watching" || media.kind === "video") return "watching";

  // Check explicit music packages before general youtube checks (music.youtube vs youtube)
  if (MUSIC_PACKAGES.some((p) => pkg.includes(p))) {
    return isMusicAd(title, artist, dur) ? "ignored" : "music";
  }
  if (VIDEO_PACKAGES.some((p) => pkg.includes(p))) {
    return "watching";
  }
  if (media.kind === "music" || media.kind === "audio") {
    return isMusicAd(title, artist, dur) ? "ignored" : "music";
  }
  if (String(device).toLowerCase() === "tv") {
    return "watching";
  }

  // Fallback by package unknown -> music unless duration/title looks like an ad
  return isMusicAd(title, artist, dur) ? "ignored" : "music";
}

export function sanitizeActiveApp(appName) {
  if (!appName) return null;
  const s = String(appName).trim();
  if (!s) return null;
  if (SENSITIVE_TEXT_RE.test(s)) return "Terminal";
  if (SENSITIVE_APP_RE.test(s)) {
    const low = s.toLowerCase();
    if (/(incognito|inprivate|private browsing|tor)/i.test(low)) return "Browser";
    if (/(whatsapp|telegram|signal|messenger|messages)/i.test(low)) return "Messaging";
    if (/(phone|dialer|contacts)/i.test(low)) return "Phone";
    if (/(paytm|phonepe|gpay|google pay|hdfc|icici|sbi|axis|kotak)/i.test(low)) return "Finance";
    return "App";
  }
  return s.slice(0, 64);
}
