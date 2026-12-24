import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { cleanPrimaryArtist, normalizeMusicText, trackLookupKey } from "./filters.js";
import { markDirty, store } from "./store.js";

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const LYRICS_CACHE = new Map();
export const ART_DIR = path.join(config.dataDir, "art");
const PUBLIC_ART_BASE = "https://git.carbon.is-a.dev/presence/v1/art";

function ensureArtDir() {
  fs.mkdirSync(ART_DIR, { recursive: true });
}

function saveBase64Artwork(keyHint, base64Str) {
  try {
    const clean = String(base64Str || "").replace(/^data:image\/[a-z+]+;base64,/i, "").trim();
    if (!clean || clean.length > 90000) return "";
    const buf = Buffer.from(clean, "base64");
    if (buf.length < 100 || buf.length > 65536) return "";
    ensureArtDir();
    const id = crypto.createHash("sha1").update(keyHint).digest("hex").slice(0, 16) + ".jpg";
    const filePath = path.join(ART_DIR, id);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, buf);
      // FIFO prune beyond 180 art files
      const files = fs.readdirSync(ART_DIR);
      if (files.length > 180) {
        files
          .map((n) => ({ n, mt: fs.statSync(path.join(ART_DIR, n)).mtimeMs }))
          .sort((a, b) => a.mt - b.mt)
          .slice(0, files.length - 150)
          .forEach((f) => {
            try { fs.unlinkSync(path.join(ART_DIR, f.n)); } catch {}
          });
      }
    }
    return `${PUBLIC_ART_BASE}/${id}`;
  } catch {
    return "";
  }
}

function tokenOverlapRatio(queryTitle, candidateTitle) {
  const qt = new Set(normalizeMusicText(queryTitle).split(" ").filter((w) => w.length >= 2));
  const ct = new Set(normalizeMusicText(candidateTitle).split(" ").filter((w) => w.length >= 2));
  if (qt.size === 0 || ct.size === 0) return 0;
  let hits = 0;
  for (const w of qt) {
    if (ct.has(w)) hits++;
  }
  return hits / Math.max(qt.size, Math.min(ct.size, qt.size + 1));
}

function cleanWatchTitle(title = "") {
  return String(title)
    .replace(/^(watching|playing)\s+/i, "")
    .replace(/\s*\(\d{4}\)\s*$/i, "")
    .replace(/\s*[·\-|:]\s*(S\d+\s*E\d+|S\d+|Season\s*\d+|Episode\s*\d+|Ep\.?\s*\d+|Netflix|Prime Video|YouTube|Crunchyroll).*$/i, "")
    .replace(/\s*\[(4K|HD|Official[^\]]*)\]/gi, "")
    .trim();
}

async function fetchJsonTimeout(url, timeoutMs = 3000) {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "CarbonPresenceHub/1.0" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  return res.json();
}

export async function resolveMusicArt(title, artist = "", fallbackCover = "") {
  const isUnknownArtist = !artist || artist.trim().toLowerCase() === "unknown artist";
  const key = `m:${trackLookupKey(title, isUnknownArtist ? "" : artist)}`;
  const cached = store.mediaCache[key];
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS && (cached.cover || fallbackCover)) {
    return { cover: cached.cover || fallbackCover, durationMs: cached.durationMs || null, resolvedArtist: cached.resolvedArtist || "" };
  }
  if (fallbackCover && !isUnknownArtist) {
    store.mediaCache[key] = { cover: fallbackCover, durationMs: cached?.durationMs || null, ts: Date.now() };
    markDirty(false);
    return { cover: fallbackCover, durationMs: cached?.durationMs || null, resolvedArtist: "" };
  }

  const primary = isUnknownArtist ? "" : cleanPrimaryArtist(artist);
  const q = encodeURIComponent(`${primary} ${title}`.trim());
  try {
    const itunes = await fetchJsonTimeout(`https://itunes.apple.com/search?term=${q}&media=music&entity=song&limit=3`, 2500);
    const items = itunes?.results || [];
    const normT = normalizeMusicText(title);
    const hit = items.find((i) => normalizeMusicText(i.trackName) === normT) || items[0];
    if (hit?.artworkUrl100 || (isUnknownArtist && hit?.artistName)) {
      const cover = hit?.artworkUrl100 ? hit.artworkUrl100.replace("100x100bb", "500x500bb") : (fallbackCover || "");
      const durationMs = typeof hit.trackTimeMillis === "number" ? hit.trackTimeMillis : null;
      const resolvedArtist = isUnknownArtist && hit?.artistName ? String(hit.artistName).trim() : "";
      store.mediaCache[key] = { cover, durationMs, resolvedArtist, ts: Date.now() };
      markDirty(false);
      return { cover, durationMs, resolvedArtist };
    }
  } catch {}

  try {
    const deezer = await fetchJsonTimeout(`https://api.deezer.com/search?q=${q}&limit=3`, 2500);
    const hit = (deezer?.data || [])[0];
    if (hit?.album?.cover_medium || hit?.album?.cover_big) {
      const cover = hit.album.cover_big || hit.album.cover_medium;
      const durationMs = typeof hit.duration === "number" ? hit.duration * 1000 : null;
      const resolvedArtist = isUnknownArtist && hit?.artist?.name ? String(hit.artist.name).trim() : "";
      store.mediaCache[key] = { cover, durationMs, resolvedArtist, ts: Date.now() };
      markDirty(false);
      return { cover, durationMs, resolvedArtist };
    }
  } catch {}

  return { cover: fallbackCover || "", durationMs: null, resolvedArtist: "" };
}

async function resolveYouTubeArt(title, subtitle = "", videoId = "") {
  if (videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return {
      cover: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
    };
  }
  const q = encodeURIComponent(`${title} ${subtitle}`.trim());
  try {
    const res = await fetch(`https://www.youtube.com/results?search_query=${q}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const html = await res.text();
      const match = html.match(/"videoId":"([A-Za-z0-9_-]{11})"/);
      if (match?.[1]) {
        return {
          cover: `https://i.ytimg.com/vi/${match[1]}/hqdefault.jpg`,
          watchUrl: `https://www.youtube.com/watch?v=${match[1]}`,
        };
      }
    }
  } catch {}
  return { cover: "", watchUrl: "" };
}

export async function resolveWatchArt(title, app = "", fallbackCover = "", opts = {}) {
  if (!title) return { cover: "", watchUrl: "" };
  const appLow = String(app).toLowerCase();
  const cleanTitle = cleanWatchTitle(title);
  const subtitle = String(opts.subtitle || "").trim();
  const videoId = String(opts.videoId || "").trim();
  const explicitUrl = String(opts.watchUrl || "").trim();
  const key = `w2:${normalizeMusicText(cleanTitle || title)}:${appLow}:${videoId}`;

  if (opts.coverData) {
    const localArt = saveBase64Artwork(key, opts.coverData);
    if (localArt) {
      const cachedUrl = store.mediaCache[key]?.watchUrl || explicitUrl || "";
      store.mediaCache[key] = { cover: localArt, watchUrl: cachedUrl, ts: Date.now() };
      markDirty(false);
      if (cachedUrl || !appLow.includes("youtube")) {
        return { cover: localArt, watchUrl: cachedUrl };
      }
    }
  }

  if (fallbackCover && /^https?:\/\//i.test(fallbackCover)) {
    return { cover: fallbackCover, watchUrl: explicitUrl || "" };
  }

  const cached = store.mediaCache[key];
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS && cached.cover) {
    return { cover: cached.cover, watchUrl: cached.watchUrl || explicitUrl || "" };
  }

  try {
    // 1. YouTube / SmartTube / Browser YouTube: NEVER fall back to TVMaze/Movies!
    if (appLow.includes("youtube") || appLow.includes("smarttube") || videoId) {
      const yt = await resolveYouTubeArt(title, subtitle, videoId);
      const finalCover = store.mediaCache[key]?.cover || yt.cover || "";
      const finalUrl = explicitUrl || yt.watchUrl || "";
      if (finalCover) {
        store.mediaCache[key] = { cover: finalCover, watchUrl: finalUrl, ts: Date.now() };
        markDirty(false);
      }
      return { cover: finalCover, watchUrl: finalUrl };
    }

    // 2. AniList for Crunchyroll / Anime
    if (appLow.includes("crunchyroll") || appLow.includes("anime") || appLow.includes("anilist")) {
      const aniRes = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: "query ($search: String) { Media(search: $search, type: ANIME) { siteUrl title { romaji english } coverImage { large medium } } }",
          variables: { search: cleanTitle },
        }),
        signal: AbortSignal.timeout(2500),
      });
      if (aniRes.ok) {
        const aniJson = await aniRes.json();
        const m = aniJson?.data?.Media;
        const cover = m?.coverImage?.large || m?.coverImage?.medium || "";
        if (cover) {
          const watchUrl = explicitUrl || m?.siteUrl || "";
          store.mediaCache[key] = { cover, watchUrl, ts: Date.now() };
          markDirty(false);
          return { cover, watchUrl };
        }
      }
    }

    // 3. TMDB (when API key is configured)
    if (config.tmdbApiKey) {
      const tmdb = await fetchJsonTimeout(
        `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(config.tmdbApiKey)}&query=${encodeURIComponent(cleanTitle)}`,
        2500
      );
      const hit = (tmdb?.results || []).find((r) => r.poster_path && tokenOverlapRatio(cleanTitle, r.title || r.name || "") >= 0.5);
      if (hit?.poster_path) {
        const cover = `https://image.tmdb.org/t/p/w342${hit.poster_path}`;
        const watchUrl = explicitUrl || `https://www.themoviedb.org/${hit.media_type === "tv" ? "tv" : "movie"}/${hit.id}`;
        store.mediaCache[key] = { cover, watchUrl, ts: Date.now() };
        markDirty(false);
        return { cover, watchUrl };
      }
    }

    // 4. IMDb suggestion CDN (keyless, fast, covers Netflix/Prime movies + series with strict title similarity)
    const slug = normalizeMusicText(cleanTitle).replace(/\s+/g, "_");
    if (slug) {
      const firstChar = slug[0].replace(/[^a-z0-9]/g, "x") || "x";
      const imdb = await fetchJsonTimeout(`https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(slug)}.json`, 2500);
      const entries = Array.isArray(imdb?.d) ? imdb.d : [];
      const best = entries.find(
        (item) =>
          item?.i?.imageUrl &&
          (item?.qid === "movie" || item?.qid === "tvSeries" || item?.qid === "tvMiniSeries" || item?.qid === "anime") &&
          tokenOverlapRatio(cleanTitle, item.l || "") >= 0.6
      );
      if (best?.i?.imageUrl) {
        const rawUrl = String(best.i.imageUrl);
        const cover = rawUrl.replace(/\._V1_.*\.jpg$/i, "._V1_UX360_.jpg");
        const watchUrl = explicitUrl || (best.id ? `https://www.imdb.com/title/${best.id}/` : "");
        store.mediaCache[key] = { cover, watchUrl, ts: Date.now() };
        markDirty(false);
        return { cover, watchUrl };
      }
    }

    // 5. TVMaze show search ONLY with strict title similarity match
    const tv = await fetchJsonTimeout(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(cleanTitle)}`, 2500);
    const tvCover = tv?.image?.medium || tv?.image?.original || "";
    if (tvCover && tokenOverlapRatio(cleanTitle, tv?.name || "") >= 0.65) {
      const watchUrl = explicitUrl || tv?.url || "";
      store.mediaCache[key] = { cover: tvCover, watchUrl, ts: Date.now() };
      markDirty(false);
      return { cover: tvCover, watchUrl };
    }
  } catch {}

  return { cover: store.mediaCache[key]?.cover || "", watchUrl: explicitUrl || "" };
}

function parseLrc(lrc = "") {
  const lines = [];
  for (const raw of String(lrc).split("\n")) {
    const m = raw.match(/^\[(\d{2}):(\d{2})\.(\d{2,3})\]\s*(.*)$/);
    if (!m) continue;
    const min = Number(m[1]);
    const sec = Number(m[2]);
    const frac = m[3].length === 2 ? Number(m[3]) * 10 : Number(m[3]);
    const text = m[4].trim();
    if (text) lines.push({ timeMs: (min * 60 + sec) * 1000 + frac, text });
  }
  return lines;
}

export async function resolveLyrics(title, artist = "") {
  if (!title) return { lines: [], plainLyrics: "" };
  const key = trackLookupKey(title, artist);
  const cached = LYRICS_CACHE.get(key);
  if (cached && Date.now() - cached.ts < 6 * 60 * 60 * 1000) {
    return cached.data;
  }

  const primary = cleanPrimaryArtist(artist);
  let data = { lines: [], plainLyrics: "" };
  try {
    const q = `track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(primary)}`;
    const hit = await fetchJsonTimeout(`https://lrclib.net/api/get?${q}`, 3000);
    if (hit?.syncedLyrics || hit?.plainLyrics) {
      data = {
        lines: hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : [],
        plainLyrics: hit.plainLyrics || "",
      };
    } else {
      const list = await fetchJsonTimeout(`https://lrclib.net/api/search?q=${encodeURIComponent(`${primary} ${title}`)}`, 3000);
      const first = Array.isArray(list) ? list.find((x) => x.syncedLyrics || x.plainLyrics) : null;
      if (first) {
        data = {
          lines: first.syncedLyrics ? parseLrc(first.syncedLyrics) : [],
          plainLyrics: first.plainLyrics || "",
        };
      }
    }
  } catch {}

  LYRICS_CACHE.set(key, { ts: Date.now(), data });
  if (LYRICS_CACHE.size > 200) {
    const oldestKey = LYRICS_CACHE.keys().next().value;
    if (oldestKey) LYRICS_CACHE.delete(oldestKey);
  }
  return data;
}
