import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

const STATE_FILE = path.join(config.dataDir, "hub_state.json");

function defaultStore() {
  return {
    privacyMode: false,
    privacy: {
      discord: true,
      music: true,
      game: true,
      watching: true,
      hardware: true,
      phone: true,
    },
    devices: {
      laptop: null,
      phone: null,
      tv: null,
    },
    deviceMusic: {
      laptop: null,
      phone: null,
      tv: null,
    },
    deviceWatching: {
      laptop: null,
      phone: null,
      tv: null,
    },
    pairedTokens: {
      laptop: [],
      phone: [],
      tv: [],
      linux: [],
    },
    musicState: null,
    watchingState: null,
    gamingState: null,
    recentListens: [],
    recentWatches: [],
    gamingStats: {
      date: "",
      weekId: "",
      todayMinutes: 0,
      weekMinutes: 0,
      playedToday: null,
      lastPlayed: null,
      lastPlayedAt: null,
      gamesToday: {},
    },
    mediaCache: {},
    processedEventIds: [],
    lbStats: {
      totalScrobbles: 0,
      weeklyScrobbles: 0,
      monthlyScrobbles: 0,
      monthlyHours: 0,
      weeklyHours: 0,
      topMonthArtist: null,
      reconciledAt: 0,
    },
  };
}

let dirty = false;
let lastDiskWrite = 0;

export const store = loadStore();

function loadStore() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const base = defaultStore();
  if (!fs.existsSync(STATE_FILE)) return base;
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return {
      ...base,
      ...parsed,
      privacyMode: false,
      privacy: { ...base.privacy, ...(parsed.privacy || {}) },
      devices: { ...base.devices, ...(parsed.devices || {}) },
      deviceMusic: { ...base.deviceMusic, ...(parsed.deviceMusic || {}) },
      deviceWatching: { ...base.deviceWatching, ...(parsed.deviceWatching || {}) },
      pairedTokens: { ...base.pairedTokens, ...(parsed.pairedTokens || {}) },
      gamingStats: { ...base.gamingStats, ...(parsed.gamingStats || {}) },
      lbStats: { ...base.lbStats, ...(parsed.lbStats || {}) },
      recentListens: Array.isArray(parsed.recentListens) ? parsed.recentListens.slice(0, 250) : [],
      recentWatches: Array.isArray(parsed.recentWatches)
        ? parsed.recentWatches.filter((w) => w && String(w.app || "").toLowerCase() !== "youtube music").slice(0, 100)
        : [],
      mediaCache: parsed.mediaCache && typeof parsed.mediaCache === "object" ? parsed.mediaCache : {},
      processedEventIds: Array.isArray(parsed.processedEventIds) ? parsed.processedEventIds.slice(-200) : [],
    };
  } catch {
    return base;
  }
}

export function markDirty(immediate = false) {
  dirty = true;
  if (immediate) {
    flushStoreNow();
  }
}

export function flushStoreNow() {
  if (!dirty) return;
  dirty = false;
  lastDiskWrite = Date.now();
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    // Prune mediaCache above 400 entries FIFO
    const cacheKeys = Object.keys(store.mediaCache);
    if (cacheKeys.length > 400) {
      cacheKeys
        .sort((a, b) => (store.mediaCache[a]?.ts || 0) - (store.mediaCache[b]?.ts || 0))
        .slice(0, cacheKeys.length - 350)
        .forEach((k) => {
          delete store.mediaCache[k];
        });
    }
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, STATE_FILE);
  } catch {}
}

export function flushStoreIfDue() {
  if (dirty && Date.now() - lastDiskWrite >= 10000) {
    flushStoreNow();
  }
}
