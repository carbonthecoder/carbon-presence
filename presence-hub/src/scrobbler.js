import { config } from "./config.js";
import { hasMetScrobbleThreshold, isMusicAd, normalizeMusicText, trackLookupKey } from "./filters.js";
import { resolveMusicArt } from "./mediaResolver.js";
import { markDirty, store } from "./store.js";

const IST_OFFSET_SEC = 5.5 * 3600;
const recentSubmittedAt = new Map();
const activeSessions = new Map(); // deviceName -> { key, title, artist, album, durationMs, activePlayMs, maxPosMs, lastTick, isPlaying, sourceDevice, cover, scrobbled }

function getTodayStartIstSec(nowSec) {
  const istMs = (nowSec + IST_OFFSET_SEC) * 1000;
  const d = new Date(istMs);
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000) - IST_OFFSET_SEC;
}

function getSundayWeekStartIstSec(nowSec) {
  const istMs = (nowSec + IST_OFFSET_SEC) * 1000;
  const d = new Date(istMs);
  const startTodayIst = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000) - IST_OFFSET_SEC;
  return startTodayIst - d.getUTCDay() * 86400;
}

function getMonthStartIstSec(nowSec) {
  const istMs = (nowSec + IST_OFFSET_SEC) * 1000;
  const d = new Date(istMs);
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000) - IST_OFFSET_SEC;
}

async function submitToListenBrainzWithRetry(entry, attempt = 1) {
  if (!config.lbToken) return false;
  const listenedAt = Math.floor(entry.ts / 1000);
  const targetKey = trackLookupKey(entry.title, entry.artist);
  const targetNorm = normalizeMusicText(entry.title);
  const safeDurSec = Math.max(30, Math.floor((entry.durationMs || 180000) / 1000));
  const minGapSec = Math.max(180, Math.floor(safeDurSec * 0.82));

  try {
    const recentRes = await fetch(`https://api.listenbrainz.org/1/user/${config.lbUser}/listens?count=15`, {
      signal: AbortSignal.timeout(4000),
    });
    if (recentRes.ok) {
      const json = await recentRes.json();
      const listens = json?.payload?.listens || [];
      const dup = listens.some((l) => {
        const lt = l.track_metadata?.track_name;
        const la = l.track_metadata?.artist_name;
        const lClient = String(l.track_metadata?.additional_info?.submission_client || "").toLowerCase();
        const same = trackLookupKey(lt, la) === targetKey || (targetNorm && normalizeMusicText(lt) === targetNorm);
        // Metrolist logs at track START while Carbon Presence logs at track END (~dur + buffer apart)
        const gapLimit = lClient.includes("metrolist") ? Math.max(360, Math.floor(safeDurSec * 1.6)) : minGapSec;
        return same && Math.abs((l.listened_at || 0) - listenedAt) < gapLimit;
      });
      if (dup) return true;
    }
  } catch {}

  try {
    const res = await fetch("https://api.listenbrainz.org/1/submit-listens", {
      method: "POST",
      headers: {
        Authorization: `Token ${config.lbToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        listen_type: "single",
        payload: [
          {
            listened_at: listenedAt,
            track_metadata: {
              artist_name: entry.artist || "Unknown Artist",
              track_name: entry.title,
              ...(entry.album ? { release_name: entry.album } : {}),
              additional_info: {
                submission_client: `carbon-presence-${entry.device || "hub"}`,
                submission_client_version: "1.0.0",
                duration_ms: Math.round(entry.durationMs || 180000),
              },
            },
          },
        ],
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (res.ok) {
      console.log(`[scrobbler] logged -> ${entry.artist} - ${entry.title} (${entry.device})`);
      return true;
    }
  } catch {}

  if (attempt < 3) {
    setTimeout(() => {
      submitToListenBrainzWithRetry(entry, attempt + 1).catch(() => {});
    }, attempt * 5000);
  }
  return false;
}

export function recordCompletedTrack(params) {
  const nowMs = params.ts || Date.now();
  const title = String(params.title || "").trim();
  const artist = String(params.artist || "Unknown Artist").trim();
  const durMs = Number(params.durationMs) || 180000;
  if (!title || isMusicAd(title, artist, durMs)) return false;
  if (!hasMetScrobbleThreshold(params.listenedMs, durMs)) return false;

  const key = trackLookupKey(title, artist);
  const titleNorm = normalizeMusicText(title);
  const minGapMs = Math.max(180000, Math.floor(durMs * 0.85));
  const lastAt = recentSubmittedAt.get(key) || recentSubmittedAt.get(titleNorm) || 0;
  if (lastAt && Math.abs(nowMs - lastAt) < minGapMs) return false;

  // Prevent duplicates already in recentListens within minGapMs
  const dupLocal = store.recentListens.some((r) => {
    const rk = trackLookupKey(r.title, r.artist);
    const rt = normalizeMusicText(r.title);
    return (rk === key || (rt && rt === titleNorm)) && Math.abs(nowMs - (r.ts || 0)) < minGapMs;
  });
  if (dupLocal) return false;

  recentSubmittedAt.set(key, nowMs);
  if (titleNorm) recentSubmittedAt.set(titleNorm, nowMs);

  const entry = {
    title,
    artist,
    album: params.album || "",
    cover: params.cover || "",
    durationMs: durMs,
    ts: nowMs,
    device: params.device || "hub",
  };

  store.recentListens.unshift(entry);
  store.recentListens = store.recentListens.slice(0, 250);
  store.lbStats.totalScrobbles = (store.lbStats.totalScrobbles || 0) + 1;
  store.lbStats.todayScrobbles = (store.lbStats.todayScrobbles || 0) + 1;
  store.lbStats.weeklyScrobbles = (store.lbStats.weeklyScrobbles || 0) + 1;
  store.lbStats.monthlyScrobbles = (store.lbStats.monthlyScrobbles || 0) + 1;
  markDirty(true);

  if (!entry.cover) {
    resolveMusicArt(title, artist)
      .then((art) => {
        if (art.cover) {
          entry.cover = art.cover;
          markDirty(false);
        }
      })
      .catch(() => {});
  }

  submitToListenBrainzWithRetry(entry).catch(() => {});
  return true;
}

export function trackMusicProgress(incoming, deviceName, nowMs) {
  const dev = String(deviceName || "hub").toLowerCase();
  const valid = Boolean(incoming && incoming.title && !isMusicAd(incoming.title, incoming.artist, incoming.durationMs));
  const curKey = valid ? trackLookupKey(incoming.title, incoming.artist) : "";
  const isPlay = Boolean(valid && incoming.isPlaying && !incoming.isPaused);
  let activeSession = activeSessions.get(dev) || null;

  if (activeSession && (!valid || activeSession.key !== curKey)) {
    const tailMs = activeSession.isPlaying ? Math.min(15000, Math.max(0, nowMs - activeSession.lastTick)) : 0;
    const durMs = activeSession.durationMs || 180000;
    const estEndPos = Math.min(durMs, activeSession.maxPosMs + tailMs);
    const totalActiveMs = activeSession.sawPlaying ? activeSession.activePlayMs + tailMs : 0;
    const reachedEnd = estEndPos >= Math.max(30000, Math.min(Math.floor(durMs * 0.98), durMs - 2500));
    const didAdvance = (activeSession.maxPosMs - activeSession.minPosMs) >= 500 || totalActiveMs >= 1500;
    // Allow completing via seek-to-end (e.g. 3:34 -> 3:36) while blocking single-tick stale carryovers & skips
    if (!activeSession.scrobbled && activeSession.sawPlaying && activeSession.hasRealDuration && reachedEnd && didAdvance && totalActiveMs >= 1000) {
      activeSession.scrobbled = true;
      recordCompletedTrack({
        title: activeSession.title,
        artist: activeSession.artist,
        album: activeSession.album,
        cover: activeSession.cover,
        durationMs: durMs,
        listenedMs: durMs,
        ts: nowMs,
        device: activeSession.sourceDevice || dev,
      });
    }
    activeSessions.delete(dev);
    activeSession = null;
  }

  if (valid && curKey) {
    const posMs = Math.max(0, Number(incoming.progressMs || 0));
    const rawDurMs = Number(incoming.durationMs || 0);
    const hasRealDur = rawDurMs > 30000;
    const durMs = hasRealDur ? rawDurMs : 180000;
    if (!activeSession || activeSession.key !== curKey) {
      activeSession = {
        key: curKey,
        title: incoming.title,
        artist: incoming.artist || "Unknown Artist",
        album: incoming.album || "",
        cover: incoming.cover || "",
        durationMs: durMs,
        hasRealDuration: hasRealDur,
        activePlayMs: 0,
        minPosMs: posMs,
        maxPosMs: posMs,
        lastTick: nowMs,
        isPlaying: isPlay,
        sawPlaying: isPlay,
        sourceDevice: dev,
        scrobbled: false,
      };
      activeSessions.set(dev, activeSession);
    } else {
      if (activeSession.isPlaying && isPlay) {
        activeSession.activePlayMs += Math.min(15000, Math.max(0, nowMs - activeSession.lastTick));
      }
      if (isPlay) activeSession.sawPlaying = true;
      activeSession.lastTick = nowMs;
      activeSession.isPlaying = isPlay;
      activeSession.sourceDevice = dev;
      if (incoming.cover) activeSession.cover = incoming.cover;
      if (posMs < activeSession.minPosMs) activeSession.minPosMs = posMs;
      if (posMs > activeSession.maxPosMs) activeSession.maxPosMs = posMs;
      if (hasRealDur) {
        activeSession.durationMs = rawDurMs;
        activeSession.hasRealDuration = true;
      }

      // Record immediately once track advances to >= 98% (or dur - 2s), including end-seeks like 3:34 -> 3:36
      const d = activeSession.durationMs || 180000;
      const reachedEndNow = posMs >= Math.max(30000, Math.min(Math.floor(d * 0.98), d - 2000));
      const didAdvanceNow = (activeSession.maxPosMs - activeSession.minPosMs) >= 500;
      if (!activeSession.scrobbled && activeSession.sawPlaying && activeSession.hasRealDuration && reachedEndNow && didAdvanceNow && activeSession.activePlayMs >= 1000) {
        activeSession.scrobbled = true;
        recordCompletedTrack({
          title: activeSession.title,
          artist: activeSession.artist,
          album: activeSession.album,
          cover: activeSession.cover,
          durationMs: d,
          listenedMs: d,
          ts: nowMs,
          device: activeSession.sourceDevice || dev,
        });
      }
    }
  }
}

export async function reconcileWithListenBrainz() {
  try {
    const [listensRes, countRes] = await Promise.all([
      fetch(`https://api.listenbrainz.org/1/user/${config.lbUser}/listens?count=100`, { signal: AbortSignal.timeout(5000) }),
      fetch(`https://api.listenbrainz.org/1/user/${config.lbUser}/listen-count`, { signal: AbortSignal.timeout(3000) }),
    ]);
    if (!listensRes.ok) return;

    const lbJson = await listensRes.json();
    const countJson = countRes.ok ? await countRes.json() : null;
    const rawListens = lbJson?.payload?.listens || [];

    const nowSec = Math.floor(Date.now() / 1000);
    const weekCut = getSundayWeekStartIstSec(nowSec);
    const monthCut = getMonthStartIstSec(nowSec);

    // Dedupe ListenBrainz records + merge recent local listens (< 5m pending indexing)
    const mergedMap = new Map();
    const addEntry = (item) => {
      if (!item?.title || isMusicAd(item.title, item.artist, item.durationMs)) return;
      const k = trackLookupKey(item.title, item.artist);
      const tNorm = normalizeMusicText(item.title);
      const dup = Array.from(mergedMap.values()).some((ex) => {
        const ek = trackLookupKey(ex.title, ex.artist);
        const et = normalizeMusicText(ex.title);
        const involvesMetrolist =
          String(ex.device || "").toLowerCase().includes("metrolist") ||
          String(item.device || "").toLowerCase().includes("metrolist");
        const maxGapMs = involvesMetrolist ? Math.max(360000, Math.round((item.durationMs || ex.durationMs || 180000) * 1.6)) : 240000;
        return (ek === k || (tNorm && et === tNorm)) && Math.abs(ex.ts - item.ts) <= maxGapMs;
      });
      if (!dup) mergedMap.set(`${k}:${item.ts}`, item);
    };

    for (const local of store.recentListens) {
      if (Date.now() - (local.ts || 0) <= 30 * 60 * 1000) addEntry(local);
    }
    for (const l of rawListens) {
      const m = l.track_metadata || {};
      const title = m.track_name || "";
      const artist = m.artist_name || "Unknown Artist";
      const sec = Number(l.listened_at || 0);
      const client = String(m.additional_info?.submission_client || "");
      if (
        title.toLowerCase().trim() === "lovers rock" &&
        client.toLowerCase().includes("carbon-presence-laptop") &&
        sec >= 1797597600 &&
        sec <= 1797604600
      ) {
        continue;
      }
      const ts = sec * 1000;
      if (!title || !ts) continue;
      const existing = store.recentListens.find(
        (r) => trackLookupKey(r.title, r.artist) === trackLookupKey(title, artist) && r.cover
      );
      addEntry({
        title,
        artist,
        album: m.release_name || "",
        cover: existing?.cover || "",
        durationMs: Number(m.additional_info?.duration_ms || 210000),
        ts,
        device: m.additional_info?.submission_client || "listenbrainz",
      });
    }

    const sorted = Array.from(mergedMap.values()).sort((a, b) => b.ts - a.ts).slice(0, 250);
    if (sorted.length > 0) {
      store.recentListens = sorted;
      // Warm missing covers for top 8 recents cleanly
      await Promise.all(
        store.recentListens.slice(0, 8).map(async (item) => {
          if (!item.cover) {
            const art = await resolveMusicArt(item.title, item.artist);
            if (art.cover) item.cover = art.cover;
          }
        })
      );
    }

    // Compute accurate daily / weekly / monthly counts from recent deduped stream
    const todayCut = getTodayStartIstSec(nowSec);
    let todayScrobbles = 0;
    let weeklyScrobbles = 0;
    let monthlyScrobbles = 0;
    let monthlyMs = 0;
    let weeklyMs = 0;
    const monthArtists = new Map();
    for (const r of store.recentListens) {
      const sec = Math.floor(r.ts / 1000);
      const dur = r.durationMs || 210000;
      if (sec >= monthCut) {
        monthlyScrobbles += 1;
        monthlyMs += dur;
        const p = String(r.artist || "").split(/[;,]/)[0].trim();
        if (p) monthArtists.set(p.toLowerCase(), { name: p, count: (monthArtists.get(p.toLowerCase())?.count || 0) + 1 });
      }
      if (sec >= weekCut) {
        weeklyScrobbles += 1;
        weeklyMs += dur;
      }
      if (sec >= todayCut) {
        todayScrobbles += 1;
      }
    }
    const topArtist = Array.from(monthArtists.values()).sort((a, b) => b.count - a.count)[0]?.name || store.lbStats.topMonthArtist;
    const lbTotal = typeof countJson?.payload?.count === "number" ? countJson.payload.count : 0;

    store.lbStats = {
      totalScrobbles: Math.max(store.lbStats.totalScrobbles || 0, lbTotal),
      todayScrobbles,
      weeklyScrobbles,
      monthlyScrobbles: Math.max(monthlyScrobbles, store.lbStats.monthlyScrobbles || 0),
      monthlyHours: Number((monthlyMs / 3600000).toFixed(1)),
      weeklyHours: Number((weeklyMs / 3600000).toFixed(1)),
      topMonthArtist: topArtist,
      reconciledAt: Date.now(),
    };
    markDirty(false);
  } catch {}
}
