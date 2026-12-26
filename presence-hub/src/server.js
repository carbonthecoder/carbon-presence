import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";
import { config } from "./config.js";
import {
  bundleConnectors,
  getConnectorConfig,
  listConnectors,
  renderConnectorSvg,
  runConnector,
  saveConnectorConfig,
} from "./connectors.js";
import {
  addWebhook,
  buildOpenApiSpec,
  getActiveFocus,
  getActiveNote,
  getHistory,
  listWebhooks,
  recordDailySnapshot,
  removeWebhook,
  renderWidgetSvg,
  setNote,
  startFocus,
  stopFocus,
} from "./extras.js";
import { classifyMedia, isMusicAd, normalizeMusicText, sanitizeActiveApp, trackLookupKey } from "./filters.js";
import { ART_DIR, resolveLyrics, resolveMusicArt, resolveWatchArt } from "./mediaResolver.js";
import { reconcileWithListenBrainz, recordCompletedTrack, trackMusicProgress } from "./scrobbler.js";
import { flushStoreIfDue, flushStoreNow, markDirty, store } from "./store.js";
import { getVpsTelemetry } from "./vpsStats.js";

const sseClients = new Set();
const pairingCodes = new Map(); // code -> { device, expiresAt }
const tvPairSessions = new Map(); // code -> { code, pollSecret, device, approved, token, expiresAt }
const suppressedPausedSlot = { laptop: null, phone: null, tv: null };
const PUBLIC_HUB_BASE = (process.env.PUBLIC_HUB_URL || "https://carbon.is-a.dev/presence").replace(/\/+$/, "");

function escapeXml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatClockMs(ms = 0) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function pickStatusSummary(state) {
  if (state.nowPlaying && !state.nowPlaying.isPaused) {
    return {
      tag: "music",
      title: `${state.nowPlaying.title}`,
      sub: state.nowPlaying.artist || "listening",
      device: state.nowPlaying.device || "laptop",
      clock: formatClockMs(state.nowPlaying.progressMs || 0),
    };
  }
  if (state.activeGame) {
    return {
      tag: "game",
      title: `${state.activeGame.name}`,
      sub: "playing",
      device: state.activeGame.device || "laptop",
      clock: state.activeGame.startedAt ? formatClockMs(Date.now() - state.activeGame.startedAt) : "00:00",
    };
  }
  if (state.nowWatching && !state.nowWatching.isPaused) {
    return {
      tag: "watching",
      title: `${state.nowWatching.title}`,
      sub: state.nowWatching.app || "streaming",
      device: state.nowWatching.device || "tv",
      clock: formatClockMs(state.nowWatching.progressMs || 0),
    };
  }
  const lap = state.devices?.laptop;
  if (lap?.isOnline && lap.workspaceApp === "Discord" && lap.workspaceDetail) {
    return {
      tag: "discord",
      title: `${lap.workspaceDetail}`,
      sub: lap.workspace || "on discord",
      device: "laptop",
      clock: lap.workspaceStartedAt ? formatClockMs(Date.now() - lap.workspaceStartedAt) : "00:00",
    };
  }
  if (lap?.isOnline) {
    return {
      tag: "online",
      title: "carbon presence",
      sub: lap.activeApp ? `${lap.activeApp}` : "laptop active",
      device: "laptop",
      clock: formatClockMs((lap.uptimeSeconds || 0) * 1000),
    };
  }
  return {
    tag: "offline",
    title: "carbon presence",
    sub: "all devices offline",
    device: "hub",
    clock: "00:00",
  };
}

function buildBadgeSvg(state) {
  const s = pickStatusSummary(state);
  const label = s.tag.toLowerCase();
  const value = `${s.title}`.slice(0, 40).toLowerCase();
  const labelW = Math.max(58, label.length * 7.2 + 24);
  const valW = Math.max(76, value.length * 6.8 + 20);
  const totalW = Math.round(labelW + valW);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="28" viewBox="0 0 ${totalW} 28" role="img" aria-label="${escapeXml(label)}: ${escapeXml(value)}">
  <rect width="${totalW}" height="28" fill="#09090b" stroke="#27272a" stroke-width="1"/>
  <rect x="0.5" y="0.5" width="${Math.round(labelW)}" height="27" fill="#18181b"/>
  <rect x="10" y="11" width="6" height="6" fill="${s.tag === "offline" ? "#52525b" : "#f4f4f5"}"/>
  <text x="22" y="18" fill="#a1a1aa" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="600">${escapeXml(label)}</text>
  <text x="${Math.round(labelW + 10)}" y="18" fill="#f4f4f5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11">${escapeXml(value)}</text>
</svg>`;
}

function buildCardSvg(state) {
  const s = pickStatusSummary(state);
  const title = s.title.slice(0, 32);
  const sub = s.sub.slice(0, 38);
  const lapOnline = Boolean(state.devices?.laptop?.isOnline);
  const phoneOnline = Boolean(state.devices?.phone?.isOnline);
  const tvOnline = Boolean(state.devices?.tv?.isOnline);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="108" viewBox="0 0 380 108" role="img" aria-label="carbon presence: ${escapeXml(title)}">
  <rect x="0.5" y="0.5" width="379" height="107" fill="#09090b" stroke="#27272a" stroke-width="1"/>
  <line x1="0" y1="31" x2="380" y2="31" stroke="#27272a" stroke-dasharray="2 3"/>
  <rect x="14" y="13" width="6" height="6" fill="${s.tag === "offline" ? "#52525b" : "#f4f4f5"}"/>
  <text x="26" y="20" fill="#a1a1aa" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10" letter-spacing="1">${escapeXml(s.tag.toUpperCase())} / ${escapeXml(s.device.toUpperCase())}</text>
  <text x="366" y="20" text-anchor="end" fill="#71717a" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10">${escapeXml(s.clock)}</text>
  <text x="14" y="59" fill="#f4f4f5" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="16" font-weight="700">${escapeXml(title)}</text>
  <text x="14" y="79" fill="#a1a1aa" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11">${escapeXml(sub)}</text>
  <text x="366" y="96" text-anchor="end" fill="#52525b" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="9">pc:${lapOnline ? "on" : "off"}  phone:${phoneOnline ? "on" : "off"}  tv:${tvOnline ? "on" : "off"}</text>
</svg>`;
}
let wss = null;
let vpsSnapshot = getVpsTelemetry();
let broadcastTimer = null;

function timingSafeMatch(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeDeviceSlot(deviceName = "laptop") {
  const d = String(deviceName || "laptop").toLowerCase();
  if (d === "windows" || d === "linux" || d === "pc" || d === "laptop") return "laptop";
  if (d === "android" || d === "mobile" || d === "phone") return "phone";
  if (d === "tv") return "tv";
  return d;
}

function authorizeDevice(req, deviceName) {
  const rawToken =
    req.headers["x-device-token"] ||
    req.headers["x-telemetry-secret"] ||
    String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!rawToken) return false;
  const normalized = String(deviceName || "").toLowerCase();
  const slot = normalizeDeviceSlot(normalized);
  const specific = config.deviceTokens[normalized] || config.deviceTokens[slot];
  if (specific && timingSafeMatch(rawToken, specific)) return true;
  const pairedList = [...(store.pairedTokens?.[normalized] || []), ...(store.pairedTokens?.[slot] || [])];
  if (pairedList.some((tok) => timingSafeMatch(rawToken, tok))) return true;
  if (config.adminToken && timingSafeMatch(rawToken, config.adminToken)) return true;
  return false;
}

function authorizeAdmin(req) {
  const rawToken =
    req.headers["x-admin-token"] ||
    req.headers["x-device-token"] ||
    req.headers["x-telemetry-secret"] ||
    String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return Boolean(config.adminToken && timingSafeMatch(rawToken, config.adminToken));
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && (config.corsOrigins.includes(origin) || origin.endsWith(".carbon.is-a.dev") || origin.startsWith("http://localhost:"))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,x-device-token,x-admin-token,x-telemetry-secret");
  res.setHeader("Cache-Control", "no-store, max-age=0");
}

function readJsonBody(req, limitBytes = 262144) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function formatTimeAgo(ts) {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function getIstDayAndWeek() {
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  const dateStr = istNow.toISOString().slice(0, 10);
  const sunday = new Date(istNow);
  sunday.setUTCDate(sunday.getUTCDate() - sunday.getUTCDay());
  const weekId = sunday.toISOString().slice(0, 10);
  return { dateStr, weekId };
}

function updateGamingStats(gameName, nowMs) {
  const { dateStr, weekId } = getIstDayAndWeek();
  if (store.gamingStats.date !== dateStr) {
    store.gamingStats.date = dateStr;
    store.gamingStats.todayMinutes = 0;
    store.gamingStats.playedToday = null;
    store.gamingStats.gamesToday = {};
  }
  if (store.gamingStats.weekId !== weekId) {
    store.gamingStats.weekId = weekId;
    store.gamingStats.weekMinutes = 0;
  }

  if (gameName) {
    const prev = store.gamingState;
    let deltaMin = 0;
    if (prev && prev.name === gameName && prev.lastSeenAt) {
      const dt = Math.min(90000, Math.max(0, nowMs - prev.lastSeenAt));
      deltaMin = dt / 60000;
    }
    store.gamingStats.todayMinutes = Number((store.gamingStats.todayMinutes + deltaMin).toFixed(2));
    store.gamingStats.weekMinutes = Number((store.gamingStats.weekMinutes + deltaMin).toFixed(2));
    store.gamingStats.playedToday = gameName;
    store.gamingStats.lastPlayed = gameName;
    store.gamingStats.lastPlayedAt = nowMs;
    store.gamingStats.gamesToday[gameName] = Number(((store.gamingStats.gamesToday[gameName] || 0) + deltaMin).toFixed(2));
    store.gamingState = {
      name: gameName,
      startedAt: prev?.name === gameName ? prev.startedAt : nowMs,
      lastSeenAt: nowMs,
      device: "laptop",
    };
  } else if (store.gamingState) {
    store.gamingState = null;
  }
}

function pickBestMusicSlot(nowMs) {
  const candidates = [];
  for (const slot of ["laptop", "phone", "tv"]) {
    const ms = store.deviceMusic?.[slot];
    if (!ms || !ms.title) continue;
    const isStalePlay = !ms.isPaused && nowMs - ms.lastSeenAt >= 30000;
    const isStalePause = ms.isPaused && ms.pausedAt && nowMs - ms.pausedAt >= 5 * 60 * 1000;
    if (isStalePlay || isStalePause) continue;
    candidates.push(ms);
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const aPlay = !a.isPaused ? 1 : 0;
    const bPlay = !b.isPaused ? 1 : 0;
    if (aPlay !== bPlay) return bPlay - aPlay;
    return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
  });
  return candidates[0];
}

function pickBestWatchSlot(nowMs) {
  const candidates = [];
  const devWeight = { tv: 3, phone: 2, laptop: 1 };
  for (const slot of ["tv", "phone", "laptop"]) {
    const ws = store.deviceWatching?.[slot];
    if (!ws || !ws.title) continue;
    const isStale = nowMs - ws.lastSeenAt >= 90000;
    const isStalePause = ws.isPaused && ws.pausedAt && nowMs - ws.pausedAt >= 4 * 60 * 1000;
    if (isStale || isStalePause) continue;
    candidates.push({ ws, w: devWeight[slot] || 0 });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const aPlay = !a.ws.isPaused ? 1 : 0;
    const bPlay = !b.ws.isPaused ? 1 : 0;
    if (aPlay !== bPlay) return bPlay - aPlay;
    if (b.w !== a.w && nowMs - a.ws.lastSeenAt < 30000 && nowMs - b.ws.lastSeenAt < 30000) {
      return b.w - a.w;
    }
    return (b.ws.lastSeenAt || 0) - (a.ws.lastSeenAt || 0);
  });
  return candidates[0].ws;
}

export function buildPublicState() {
  const nowMs = Date.now();
  const privacy = {
    discord: true,
    music: true,
    game: true,
    watching: true,
    hardware: true,
    phone: true,
    ...(store.privacy || {}),
  };
  const isPrivacy = false;

  const laptop = store.devices.laptop;
  const phone = store.devices.phone;
  const tv = store.devices.tv;
  const laptopOnline = Boolean(laptop && nowMs - laptop.lastSeenAt < 90000);
  const phoneOnline = Boolean(phone && nowMs - phone.lastSeenAt < 90000);
  const tvOnline = Boolean(tv && nowMs - tv.lastSeenAt < 90000);

  let nowPlaying = null;
  const ms = privacy.music ? pickBestMusicSlot(nowMs) : null;
  if (ms) {
    const dur = ms.durationMs || 180000;
    const elapsed = ms.isPaused
      ? Math.min(dur, Math.max(0, ms.progressMs || 0))
      : Math.min(dur, Math.max(0, nowMs - (ms.startedAt || nowMs)));
    nowPlaying = {
      title: ms.title,
      artist: ms.artist,
      album: ms.album || "",
      cover: ms.cover || "",
      durationMs: dur,
      progressMs: elapsed,
      startedAt: ms.isPaused ? null : ms.startedAt,
      pausedAt: ms.pausedAt || null,
      isPlaying: !ms.isPaused,
      isPaused: Boolean(ms.isPaused),
      device: ms.device,
      app: ms.app || "",
    };
  }

  let nowWatching = null;
  const ws = privacy.watching ? pickBestWatchSlot(nowMs) : null;
  if (ws) {
    nowWatching = {
      title: ws.title,
      subtitle: ws.subtitle || "",
      app: ws.app || "",
      device: ws.device || "tv",
      cover: ws.cover || "",
      watchUrl: ws.watchUrl || "",
      durationMs: ws.durationMs || 0,
      progressMs: ws.isPaused
        ? Math.max(0, ws.progressMs || 0)
        : ws.startedAt
        ? Math.max(0, nowMs - ws.startedAt)
        : ws.progressMs || 0,
      startedAt: ws.startedAt || null,
      pausedAt: ws.pausedAt || null,
      isPaused: Boolean(ws.isPaused),
    };
  }

  const activeGame =
    privacy.game && store.gamingState && nowMs - store.gamingState.lastSeenAt < 90000
      ? {
          name: store.gamingState.name,
          startedAt: store.gamingState.startedAt,
          elapsedMinutes: Math.floor(Math.max(0, nowMs - store.gamingState.startedAt) / 60000),
          device: store.gamingState.device || "laptop",
        }
      : null;

  const recentListens = privacy.music
    ? store.recentListens.slice(0, 12).map((r) => ({
        title: r.title,
        artist: r.artist,
        album: r.album || "",
        image: r.cover || "",
        ts: r.ts,
        time: formatTimeAgo(r.ts),
        durationMs: r.durationMs || 180000,
        device: r.device || "",
      }))
    : [];

  const recentWatches = [];

  return {
    serverNow: nowMs,
    privacyMode: isPrivacy,
    privacy,
    nowPlaying,
    nowWatching,
    activeGame,
    statusNote: getActiveNote(),
    focus: getActiveFocus(),
    recentListens,
    recentWatches,
    stats: store.lbStats,
    gaming: privacy.game
      ? {
          todayMinutes: Math.round(store.gamingStats.todayMinutes || 0),
          weekMinutes: Math.round(store.gamingStats.weekMinutes || 0),
          playedToday: store.gamingStats.playedToday,
          lastPlayed: store.gamingStats.lastPlayed,
          lastPlayedAt: store.gamingStats.lastPlayedAt || null,
        }
      : { todayMinutes: 0, weekMinutes: 0, playedToday: null, lastPlayed: null, lastPlayedAt: null },
    devices: {
      laptop: laptop
        ? {
            isOnline: laptopOnline,
            lastUpdated: new Date(laptop.lastSeenAt).toISOString(),
            activeApp: laptop.activeApp || null,
            workspace: !privacy.discord && laptop.workspaceApp === "Discord" ? null : (laptop.workspace || null),
            workspaceApp: !privacy.discord && laptop.workspaceApp === "Discord" ? null : (laptop.workspaceApp || null),
            workspaceDetail: !privacy.discord && laptop.workspaceApp === "Discord" ? null : (laptop.workspaceDetail || null),
            workspaceKind: !privacy.discord && laptop.workspaceApp === "Discord" ? null : (laptop.workspaceKind || null),
            workspaceLang: laptop.workspaceLang || null,
            workspaceBranch: laptop.workspaceBranch || null,
            workspaceUrl: !privacy.discord && laptop.workspaceApp === "Discord" ? null : (laptop.workspaceUrl || null),
            discordRunning: privacy.discord
              ? (typeof laptop.discordRunning === "boolean" ? laptop.discordRunning : null)
              : null,
            workspaceStartedAt: !privacy.discord && laptop.workspaceApp === "Discord" ? null : (laptop.workspaceStartedAt || null),
            idleState: laptop.idleState || "active",
            battery: privacy.hardware ? (laptop.battery || null) : null,
            cpu: privacy.hardware ? (laptop.cpu || null) : null,
            ram: privacy.hardware ? (laptop.ram || null) : null,
            disk: privacy.hardware ? (laptop.disk || null) : null,
            network: privacy.hardware ? (laptop.network || null) : null,
            uptimeSeconds: privacy.hardware ? (laptop.uptimeSeconds || 0) : 0,
            os: laptop.os || null,
            osLabel: laptop.osLabel || null,
            screenTime: privacy.hardware ? (laptop.screenTime || null) : null,
          }
        : null,
      phone: phone && privacy.phone
        ? {
            isOnline: phoneOnline,
            lastUpdated: new Date(phone.lastSeenAt).toISOString(),
            activeApp: phone.activeApp || null,
            appDetail: phone.appDetail || null,
            appKind: phone.appKind || null,
            appElapsedMinutes: typeof phone.appElapsedMinutes === "number" ? phone.appElapsedMinutes : null,
            screenTimeMinutes: typeof phone.screenTimeMinutes === "number" ? phone.screenTimeMinutes : null,
            battery: phone.battery || null,
            tempC: typeof phone.tempC === "number" ? phone.tempC : null,
            wattageW: typeof phone.wattageW === "number" ? phone.wattageW : null,
            network: phone.network || null,
            profile: phone.profile || "main",
          }
        : phone
        ? { isOnline: phoneOnline, lastUpdated: new Date(phone.lastSeenAt).toISOString() }
        : null,
      tv: tv
        ? {
            isOnline: tvOnline,
            lastUpdated: new Date(tv.lastSeenAt).toISOString(),
          }
        : null,
      vps: vpsSnapshot,
    },
    diagnostics: {
      laptopAgeSec: laptop?.lastSeenAt ? Math.max(0, Math.floor((nowMs - laptop.lastSeenAt) / 1000)) : null,
      phoneAgeSec: phone?.lastSeenAt ? Math.max(0, Math.floor((nowMs - phone.lastSeenAt) / 1000)) : null,
      tvAgeSec: store.devices.tv?.lastSeenAt ? Math.max(0, Math.floor((nowMs - store.devices.tv.lastSeenAt) / 1000)) : null,
    },
  };
}

function scheduleBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const payload = JSON.stringify({ type: "state", data: buildPublicState() });
    if (wss) {
      for (const client of wss.clients) {
        if (client.readyState === 1) {
          client.send(payload);
        }
      }
    }
    const sseMsg = `data: ${payload}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(sseMsg);
      } catch {
        sseClients.delete(res);
      }
    }
  }, 60);
}

async function handleIngest(body, nowMs) {
  const devRaw = String(body.device || "laptop").toLowerCase();
  const slot = normalizeDeviceSlot(devRaw);
  const deviceKey = slot;

  if (body.eventId) {
    if (store.processedEventIds.includes(body.eventId)) {
      return { ok: true, deduped: true };
    }
    store.processedEventIds.push(body.eventId);
    if (store.processedEventIds.length > 200) store.processedEventIds = store.processedEventIds.slice(-200);
  }

  // Global privacy lock stays disabled; visibility is controlled strictly by each client's app allowlist.
  store.privacyMode = false;

  // Handle explicit offline completed track buffer
  if (body.completedTrack && body.completedTrack.title) {
    const ct = body.completedTrack;
    recordCompletedTrack({
      title: ct.title,
      artist: ct.artist || "Unknown Artist",
      album: ct.album || "",
      durationMs: Number(ct.durationMs || ct.duration_ms || 180000),
      listenedMs: Number(ct.listenedMs || ct.listened_ms || 0),
      ts: nowMs,
      device: devRaw,
    });
  }

  // Update compute device nodes (laptop, phone only — TV stays tracked for stream health)
  if (deviceKey === "laptop") {
    const prevLaptop = store.devices.laptop;
    const nextWs = body.workspace ? sanitizeActiveApp(String(body.workspace)) : null;
    const nextWsApp = body.workspaceApp ? sanitizeActiveApp(String(body.workspaceApp)) : null;
    const nextWsDetail = body.workspaceDetail ? sanitizeActiveApp(String(body.workspaceDetail)) : null;
    const nextWsKind = body.workspaceKind ? sanitizeActiveApp(String(body.workspaceKind)).toLowerCase() : null;
    const nextWsLang = body.workspaceLang ? sanitizeActiveApp(String(body.workspaceLang)).toLowerCase() : null;
    const nextWsBranch = body.workspaceBranch ? sanitizeActiveApp(String(body.workspaceBranch)) : null;
    const wsStartedAt = nextWs
      ? (prevLaptop?.workspace === nextWs && prevLaptop?.workspaceStartedAt ? prevLaptop.workspaceStartedAt : nowMs)
      : null;
    store.devices.laptop = {
      lastSeenAt: nowMs,
      activeApp: sanitizeActiveApp(body.activeApp || body.screen_time?.active_app),
      workspace: nextWs,
      workspaceApp: nextWsApp,
      workspaceDetail: nextWsDetail,
      workspaceKind: nextWsKind,
      workspaceLang: nextWsLang,
      workspaceBranch: nextWsBranch,
      discordRunning: typeof body.discordRunning === "boolean" ? body.discordRunning : null,
      workspaceStartedAt: wsStartedAt,
      idleState: body.idleState === "away" ? "away" : "active",
      battery: body.battery || null,
      cpu: body.cpu || null,
      ram: body.ram || null,
      disk: body.disk || null,
      network: body.network || null,
      uptimeSeconds: Number(body.uptimeSeconds ?? body.uptime_seconds ?? 0),
      os: body.os ? String(body.os).toLowerCase().slice(0, 32) : (prevLaptop?.os || null),
      osLabel: body.osLabel ? String(body.osLabel).slice(0, 40) : (prevLaptop?.osLabel || null),
      screenTime: body.screenTime || body.screen_time || null,
    };
    const gameName = body.game || body.gaming?.current_game || null;
    updateGamingStats(gameName ? String(gameName) : null, nowMs);
  } else if (deviceKey === "phone") {
    const incomingProfile = body.profile === "private" ? "private" : "main";
    const prevPhone = store.devices.phone || {};
    const sanitizedApp = sanitizeActiveApp(body.activeApp);
    const sanitizedDetail = body.appDetail ? sanitizeActiveApp(String(body.appDetail)) : null;
    const sanitizedKind = body.appKind ? sanitizeActiveApp(String(body.appKind)).toLowerCase() : null;
    const keepMainApp = incomingProfile === "main" && prevPhone.profile === "private" && prevPhone.lastSeenAt && nowMs - prevPhone.lastSeenAt < 12000 && prevPhone.activeApp && !sanitizedApp;
    store.devices.phone = {
      lastSeenAt: nowMs,
      activeApp: keepMainApp ? prevPhone.activeApp : sanitizedApp,
      appDetail: keepMainApp ? (prevPhone.appDetail || null) : sanitizedDetail,
      appKind: keepMainApp ? (prevPhone.appKind || null) : sanitizedKind,
      appElapsedMinutes: keepMainApp
        ? prevPhone.appElapsedMinutes
        : (typeof body.appElapsedMinutes === "number" ? body.appElapsedMinutes : null),
      screenTimeMinutes: typeof body.screenTimeMinutes === "number" ? body.screenTimeMinutes : (prevPhone.screenTimeMinutes ?? null),
      battery: body.battery || prevPhone.battery || null,
      tempC: typeof body.tempC === "number" ? body.tempC : (typeof body.battery?.temp === "number" ? body.battery.temp : prevPhone.tempC ?? null),
      wattageW: typeof body.wattageW === "number" ? body.wattageW : null,
      network: body.network || prevPhone.network || null,
      profile: sanitizedApp ? incomingProfile : "main",
    };
  } else if (deviceKey === "tv") {
    store.devices.tv = { lastSeenAt: nowMs };
  }

  // Classify & route incoming media per device slot so devices never overwrite each other
  if (!store.deviceMusic) store.deviceMusic = { laptop: null, phone: null, tv: null };
  if (!store.deviceWatching) store.deviceWatching = { laptop: null, phone: null, tv: null };

  const incomingMedia = body.media || null;
  if (incomingMedia) {
    const explicitKind = String(incomingMedia.kind || "").toLowerCase();
    const kind = explicitKind === "music" || explicitKind === "watching"
      ? (classifyMedia(incomingMedia, devRaw) === "ignored" ? "ignored" : explicitKind)
      : classifyMedia(incomingMedia, devRaw);
    const durMs = Math.max(0, Number(incomingMedia.durationMs ?? incomingMedia.duration_ms ?? 0));
    const posMs = Math.max(0, Number(incomingMedia.positionMs ?? incomingMedia.position_ms ?? incomingMedia.progressMs ?? 0));
    const isPaused = Boolean(incomingMedia.isPaused ?? incomingMedia.is_paused ?? incomingMedia.isPlaying === false ?? incomingMedia.is_playing === false);

    if (kind === "music") {
      const prevSlot = store.deviceMusic[slot];
      const incKey = trackLookupKey(incomingMedia.title, incomingMedia.artist);
      const incPausedAt = Number(incomingMedia.pausedAt || incomingMedia.paused_at || 0);
      const suppressed = suppressedPausedSlot[slot];

      if (!isPaused) {
        suppressedPausedSlot[slot] = null;
      } else if (
        (suppressed && suppressed.key === incKey && Math.abs(posMs - suppressed.posMs) <= 2500) ||
        (!prevSlot && incPausedAt > 0 && nowMs - incPausedAt >= 5 * 60 * 1000)
      ) {
        markDirty(false);
        return { ok: true, suppressedStalePause: true };
      }

      const prevSame =
        prevSlot &&
        trackLookupKey(prevSlot.title, prevSlot.artist) === incKey;
      const heldPos =
        isPaused && posMs === 0 && prevSame
          ? prevSlot.isPaused
            ? prevSlot.progressMs
            : Math.min(durMs || prevSlot.durationMs || 180000, Math.max(0, nowMs - (prevSlot.startedAt || nowMs)))
          : posMs;

      const resolvedArt = await resolveMusicArt(incomingMedia.title, incomingMedia.artist, incomingMedia.cover || incomingMedia.artUrl || "");
      const cleanArtist =
        incomingMedia.artist && String(incomingMedia.artist).trim().toLowerCase() !== "unknown artist"
          ? String(incomingMedia.artist).trim()
          : (resolvedArt.resolvedArtist || "Unknown Artist");
      const finalDur = durMs > 30000 ? durMs : (resolvedArt.durationMs || 180000);
      const incStartedAt = Number(incomingMedia.startedAt || incomingMedia.started_at || 0);
      const validIncStartedAt =
        !isPaused && incStartedAt > 0 && incStartedAt >= nowMs - finalDur - 5000 && incStartedAt <= nowMs + 5000;
      const validIncPausedAt =
        isPaused && incPausedAt > 0 && incPausedAt >= nowMs - 5 * 60 * 1000 && incPausedAt <= nowMs + 5000;
      const startedAt = isPaused
        ? (prevSlot?.startedAt || nowMs - heldPos)
        : (validIncStartedAt ? incStartedAt : nowMs - heldPos);
      const resolvedPausedAt = isPaused
        ? (validIncPausedAt ? incPausedAt : (prevSame && prevSlot.pausedAt ? prevSlot.pausedAt : nowMs))
        : null;

      const slotEntry = {
        key: trackLookupKey(incomingMedia.title, cleanArtist),
        title: String(incomingMedia.title).trim(),
        artist: cleanArtist,
        album: String(incomingMedia.album || "").trim(),
        cover: resolvedArt.cover || "",
        durationMs: finalDur,
        progressMs: Math.min(finalDur, heldPos),
        startedAt,
        pausedAt: resolvedPausedAt,
        isPaused,
        device: devRaw,
        app: String(incomingMedia.app || incomingMedia.packageName || "").trim(),
        lastSeenAt: nowMs,
      };
      store.deviceMusic[slot] = slotEntry;
      store.musicState = slotEntry;
      trackMusicProgress({ ...slotEntry, isPlaying: !isPaused }, devRaw, nowMs);
      if (store.deviceWatching[slot] && nowMs - store.deviceWatching[slot].lastSeenAt > 4000) {
        store.deviceWatching[slot] = null;
      }
    } else if (kind === "watching") {
      const appName = String(incomingMedia.app || incomingMedia.packageName || (devRaw === "tv" ? "Google TV" : "Video")).trim();
      const prevWatch = store.deviceWatching[slot];
      const sameWatch = prevWatch && normalizeMusicText(prevWatch.title) === normalizeMusicText(incomingMedia.title);
      const watchMeta = await resolveWatchArt(incomingMedia.title, appName, incomingMedia.cover || "", {
        subtitle: incomingMedia.artist || incomingMedia.subtitle || "",
        videoId: incomingMedia.videoId || "",
        watchUrl: incomingMedia.watchUrl || "",
        coverData: incomingMedia.coverData || "",
      });
      const heldWatchPos =
        isPaused && posMs === 0 && sameWatch
          ? prevWatch.isPaused
            ? prevWatch.progressMs
            : Math.max(0, nowMs - (prevWatch.startedAt || nowMs))
          : posMs;

      const watchEntry = {
        title: String(incomingMedia.title).trim(),
        subtitle: String(incomingMedia.artist || incomingMedia.subtitle || "").trim(),
        app: appName,
        device: devRaw,
        cover: watchMeta.cover || (sameWatch ? prevWatch.cover : ""),
        watchUrl: watchMeta.watchUrl || (sameWatch ? prevWatch.watchUrl : ""),
        durationMs: durMs,
        progressMs: heldWatchPos,
        startedAt: isPaused ? null : heldWatchPos > 0 ? nowMs - heldWatchPos : (sameWatch && prevWatch.startedAt ? prevWatch.startedAt : nowMs),
        pausedAt: isPaused ? (sameWatch && prevWatch.pausedAt ? prevWatch.pausedAt : nowMs) : null,
        isPaused,
        lastSeenAt: nowMs,
      };
      store.deviceWatching[slot] = watchEntry;
      store.watchingState = watchEntry;
      if (store.recentWatches.length > 0) {
        store.recentWatches = [];
      }
      if (store.deviceMusic[slot] && nowMs - store.deviceMusic[slot].lastSeenAt > 4000) {
        trackMusicProgress(null, devRaw, nowMs);
        store.deviceMusic[slot] = null;
      }
    } else if (kind === "ignored") {
      if (store.deviceMusic[slot]) {
        trackMusicProgress(null, devRaw, nowMs);
        store.deviceMusic[slot] = null;
      }
    }
  } else {
    if (store.deviceMusic[slot]) {
      trackMusicProgress(null, devRaw, nowMs);
      store.deviceMusic[slot] = null;
    }
    if (store.deviceWatching[slot]) {
      store.deviceWatching[slot] = null;
    }
  }

  markDirty(false);
  scheduleBroadcast();
  return { ok: true };
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname.replace(/^\/presence(?=\/|$)/, "") || "/";

  if (req.method === "GET" && pathname === "/health") {
    const state = buildPublicState();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        uptimeSec: Math.floor(process.uptime()),
        memMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        wsClients: wss ? wss.clients.size : 0,
        sseClients: sseClients.size,
        recentListens: store.recentListens.length,
        devicesOnline: [state.devices.laptop?.isOnline, state.devices.phone?.isOnline].filter(Boolean).length,
      })
    );
    return;
  }

  if (req.method === "GET" && pathname === "/v1/state") {
    const state = buildPublicState();
    const includeCsv = url.searchParams.get("include") || "";
    if (includeCsv.trim()) {
      state.connectors = await bundleConnectors(includeCsv, { isAdmin: authorizeAdmin(req) });
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(state));
    return;
  }

  if (req.method === "GET" && pathname === "/v1/badge.svg") {
    res.writeHead(200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
    });
    res.end(buildBadgeSvg(buildPublicState()));
    return;
  }

  if (req.method === "GET" && pathname === "/v1/card.svg") {
    res.writeHead(200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
    });
    res.end(buildCardSvg(buildPublicState()));
    return;
  }

  if (req.method === "GET" && pathname === "/v1/devices") {
    const state = buildPublicState();
    const isAdmin = authorizeAdmin(req);
    const slots = ["laptop", "phone", "tv", "linux"];
    const items = slots.map((slot) => {
      const dev = store.devices[slot] || (slot === "linux" ? store.devices.laptop : null);
      const tokens = Array.isArray(store.pairedTokens?.[slot]) ? store.pairedTokens[slot].length : 0;
      const ageSec = dev?.lastSeenAt ? Math.max(0, Math.floor((Date.now() - dev.lastSeenAt) / 1000)) : null;
      return {
        device: slot,
        isOnline: Boolean(ageSec !== null && ageSec < 90),
        ageSec,
        pairedCount: tokens,
        canRevoke: isAdmin && tokens > 0,
      };
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, devices: items, privacy: state.privacy }));
    return;
  }

  if (req.method === "GET" && pathname === "/v1/lyrics") {
    const track = url.searchParams.get("track") || "";
    const artist = url.searchParams.get("artist") || "";
    const [lyrics, art] = await Promise.all([resolveLyrics(track, artist), resolveMusicArt(track, artist)]);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ...lyrics, cover: art.cover }));
    return;
  }

  if (req.method === "GET" && pathname === "/v1/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Connection": "keep-alive",
      "Cache-Control": "no-cache",
    });
    res.write(`data: ${JSON.stringify({ type: "state", data: buildPublicState() })}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  if (req.method === "POST" && pathname === "/v1/ingest") {
    try {
      const body = await readJsonBody(req);
      if (!authorizeDevice(req, body.device)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized device" }));
        return;
      }
      const result = await handleIngest(body, Date.now());
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/v1/downloads/")) {
    const file = pathname.slice("/v1/downloads/".length);
    if (file === "CarbonPresence-Windows.exe") {
      const target = path.join(config.dataDir, "downloads", file);
      if (fs.existsSync(target)) {
        const stat = fs.statSync(target);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": stat.size,
          "Content-Disposition": `attachment; filename="${file}"`,
        });
        fs.createReadStream(target).pipe(res);
        return;
      }
    }
    res.writeHead(404);
    res.end();
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/v1/art/")) {
    const file = pathname.slice("/v1/art/".length);
    if (/^[a-f0-9]{16}\.jpg$/.test(file)) {
      const target = path.join(ART_DIR, file);
      if (fs.existsSync(target)) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400" });
        fs.createReadStream(target).pipe(res);
        return;
      }
    }
    res.writeHead(404);
    res.end();
    return;
  }

  if (req.method === "POST" && pathname === "/v1/pair/create") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const dev = normalizeDeviceSlot(body.device || "phone");
      const now = Date.now();
      for (const [k, v] of pairingCodes.entries()) {
        if (v.expiresAt <= now) pairingCodes.delete(k);
      }
      const code = String(crypto.randomInt(100000, 999999));
      const expiresAt = now + 5 * 60 * 1000;
      pairingCodes.set(code, { device: dev, expiresAt });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, code, device: dev, expiresAt }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }

  if (req.method === "POST" && pathname === "/v1/pair/claim") {
    try {
      const body = await readJsonBody(req);
      const code = String(body.code || "").trim();
      const entry = pairingCodes.get(code);
      if (!entry || entry.expiresAt <= Date.now()) {
        pairingCodes.delete(code);
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid or expired code" }));
        return;
      }
      pairingCodes.delete(code);
      const slot = normalizeDeviceSlot(body.device || entry.device);
      const token = crypto.randomBytes(20).toString("hex");
      if (!store.pairedTokens) store.pairedTokens = {};
      const list = Array.isArray(store.pairedTokens[slot]) ? store.pairedTokens[slot] : [];
      list.push(token);
      store.pairedTokens[slot] = list.slice(-6);
      markDirty(true);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        device: slot,
        hubUrl: `${PUBLIC_HUB_BASE}/v1/ingest`,
        token,
      }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }

  if (req.method === "POST" && pathname === "/v1/pair/tv-init") {
    const now = Date.now();
    for (const [k, v] of tvPairSessions.entries()) {
      if (v.expiresAt <= now) tvPairSessions.delete(k);
    }
    const code = String(crypto.randomInt(100000, 999999));
    const pollSecret = crypto.randomBytes(16).toString("hex");
    const expiresAt = now + 5 * 60 * 1000;
    tvPairSessions.set(code, { code, pollSecret, device: "tv", approved: false, token: null, expiresAt });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, code, pollSecret, expiresAt }));
    return;
  }

  if (req.method === "POST" && pathname === "/v1/pair/tv-approve") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const code = String(body.code || "").replace(/\D/g, "").trim();
      const entry = tvPairSessions.get(code);
      if (!entry || entry.expiresAt <= Date.now()) {
        tvPairSessions.delete(code);
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid or expired TV code" }));
        return;
      }
      const token = crypto.randomBytes(20).toString("hex");
      if (!store.pairedTokens) store.pairedTokens = {};
      const list = Array.isArray(store.pairedTokens.tv) ? store.pairedTokens.tv : [];
      list.push(token);
      store.pairedTokens.tv = list.slice(-6);
      entry.approved = true;
      entry.token = token;
      markDirty(true);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, device: "tv", code }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }

  if (req.method === "GET" && pathname === "/v1/pair/tv-poll") {
    const code = String(url.searchParams.get("code") || "").replace(/\D/g, "").trim();
    const secret = String(url.searchParams.get("secret") || "").trim();
    const entry = tvPairSessions.get(code);
    if (!entry || entry.expiresAt <= Date.now() || !timingSafeMatch(entry.pollSecret, secret)) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Invalid or expired session" }));
      return;
    }
    if (!entry.approved || !entry.token) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, status: "pending" }));
      return;
    }
    const token = entry.token;
    tvPairSessions.delete(code);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      ok: true,
      status: "approved",
      device: "tv",
      hubUrl: `${PUBLIC_HUB_BASE}/v1/ingest`,
      token,
    }));
    return;
  }

  if (req.method === "POST" && pathname === "/v1/token/revoke") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const slot = normalizeDeviceSlot(body.device || "phone");
      if (store.pairedTokens) store.pairedTokens[slot] = [];
      markDirty(true);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, revoked: slot }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }

  if (req.method === "POST" && pathname === "/v1/privacy") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const allowed = ["discord", "music", "game", "watching", "hardware", "phone"];
      if (!store.privacy) {
        store.privacy = { discord: true, music: true, game: true, watching: true, hardware: true, phone: true };
      }
      for (const key of allowed) {
        if (typeof body[key] === "boolean") {
          store.privacy[key] = body[key];
        }
      }
      markDirty(true);
      scheduleBroadcast();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, privacy: store.privacy }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }

  // Optional third-party connectors
  if (req.method === "GET" && pathname === "/v1/connectors") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ connectors: listConnectors() }));
    return;
  }
  if (req.method === "GET" && pathname === "/v1/connectors/config") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(getConnectorConfig()));
    return;
  }
  if (req.method === "POST" && pathname === "/v1/connectors/config") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const updated = saveConnectorConfig(body || {});
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, config: updated }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }
  if (req.method === "GET" && pathname.startsWith("/v1/connectors/") && pathname.endsWith(".svg")) {
    const id = pathname.slice("/v1/connectors/".length, -4).split("/")[0].toLowerCase();
    const result = await runConnector(id, url.searchParams, { isAdmin: authorizeAdmin(req) });
    res.writeHead(result.status === 403 ? 403 : 200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-cache" });
    res.end(renderConnectorSvg(id, result.status === 200 ? result.body : { error: result.body?.error || "Unavailable" }));
    return;
  }
  if (req.method === "GET" && pathname.startsWith("/v1/connectors/")) {
    const id = pathname.slice("/v1/connectors/".length).split("/")[0].toLowerCase();
    const result = await runConnector(id, url.searchParams, { isAdmin: authorizeAdmin(req) });
    res.writeHead(result.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(result.body));
    return;
  }

  // Expiring status note
  if (req.method === "GET" && pathname === "/v1/note") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ note: getActiveNote() }));
    return;
  }
  if (req.method === "POST" && pathname === "/v1/note") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const note = setNote(body || {});
      scheduleBroadcast();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, note }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }
  if (req.method === "DELETE" && pathname === "/v1/note") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    setNote({ text: "" });
    scheduleBroadcast();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, note: null }));
    return;
  }

  // Focus / Pomodoro timer
  if (req.method === "GET" && pathname === "/v1/focus") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(getActiveFocus()));
    return;
  }
  if (req.method === "POST" && pathname === "/v1/focus") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const focus = startFocus(body || {});
      scheduleBroadcast();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, focus }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
    }
    return;
  }
  if (req.method === "DELETE" && pathname === "/v1/focus") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const focus = stopFocus();
    scheduleBroadcast();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, focus }));
    return;
  }

  // Daily historical snapshots
  if (req.method === "GET" && pathname === "/v1/history") {
    const days = Number(url.searchParams.get("days") || 30);
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(getHistory(days)));
    return;
  }

  // Outbound signed webhooks
  if (req.method === "GET" && pathname === "/v1/webhooks") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ webhooks: listWebhooks() }));
    return;
  }
  if (req.method === "POST" && pathname === "/v1/webhooks") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req);
      const hook = addWebhook(body || {});
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, webhook: { id: hook.id, url: hook.url, events: hook.events } }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err?.message || "Invalid webhook") }));
    }
    return;
  }
  if (req.method === "DELETE" && pathname.startsWith("/v1/webhooks/")) {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const id = pathname.slice("/v1/webhooks/".length).split("/")[0];
    const ok = removeWebhook(id);
    res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok }));
    return;
  }

  // Embeddable SVG widget pack
  if (req.method === "GET" && pathname.startsWith("/v1/widgets/") && pathname.endsWith(".svg")) {
    const kind = pathname.slice("/v1/widgets/".length, -4).toLowerCase();
    const svg = renderWidgetSvg(kind, buildPublicState());
    res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-cache" });
    res.end(svg);
    return;
  }

  // OpenAPI 3.1 spec
  if (req.method === "GET" && pathname === "/v1/openapi.json") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(buildOpenApiSpec(PUBLIC_HUB_BASE)));
    return;
  }

  // Chronological timeline feed across music, game, focus, and note
  if (req.method === "GET" && pathname === "/v1/timeline") {
    const events = [];
    const note = getActiveNote();
    if (note) {
      events.push({ kind: "note", title: note.text, sub: note.mood || "note", ts: note.createdAt || Date.now() });
    }
    const focus = getActiveFocus();
    if (focus?.active) {
      events.push({ kind: "focus", title: focus.label, sub: `${focus.durationMin}m ${focus.mode}`, ts: focus.startedAt || Date.now() });
    }
    if (store.gamingState?.name) {
      events.push({ kind: "game", title: store.gamingState.name, sub: "Active game", ts: store.gamingState.lastSeenAt || Date.now() });
    }
    for (const r of (store.recentListens || []).slice(0, 12)) {
      events.push({ kind: "music", title: r.title, sub: r.artist || "", ts: r.ts || 0 });
    }
    events.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ events: events.slice(0, 20) }));
    return;
  }

  // Admin-only full hub backup export/import for painless VPS migration
  if (req.method === "GET" && pathname === "/v1/backup") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const readSafe = (name) => {
      try {
        const p = path.join(config.dataDir, name);
        return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null;
      } catch {
        return null;
      }
    };
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Disposition": "attachment; filename=\"carbon-presence-backup.json\"",
    });
    res.end(JSON.stringify({
      exportedAt: new Date().toISOString(),
      hubState: readSafe("hub_state.json"),
      extras: readSafe("extras.json"),
      history: readSafe("history.json"),
      connectors: readSafe("connectors.json"),
    }, null, 2));
    return;
  }

  if (req.method === "POST" && pathname === "/v1/backup") {
    if (!authorizeAdmin(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    try {
      const body = await readJsonBody(req, 5 * 1024 * 1024);
      fs.mkdirSync(config.dataDir, { recursive: true });
      const writeSafe = (name, obj) => {
        if (obj && typeof obj === "object") {
          fs.writeFileSync(path.join(config.dataDir, name), JSON.stringify(obj, null, 2));
          return true;
        }
        return false;
      };
      const restored = {
        hubState: writeSafe("hub_state.json", body.hubState),
        extras: writeSafe("extras.json", body.extras),
        history: writeSafe("history.json", body.history),
        connectors: writeSafe("connectors.json", body.connectors),
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, restored, note: "Restart hub to reload restored state into memory." }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid backup JSON" }));
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname.replace(/^\/presence(?=\/|$)/, "") || "/";
  if (pathname !== "/v1/ws" && pathname !== "/ws") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "state", data: buildPublicState() }));
});

// Dead-man sweeper + VPS stats + ListenBrainz reconciler
setInterval(() => {
  const nowMs = Date.now();
  let changed = false;

  for (const slot of ["laptop", "phone", "tv"]) {
    const ms = store.deviceMusic?.[slot];
    if (ms) {
      if (!ms.isPaused && nowMs - ms.lastSeenAt > 65000) {
        trackMusicProgress(null, ms.device || slot, nowMs);
        store.deviceMusic[slot] = null;
        changed = true;
      } else if (ms.isPaused && ms.pausedAt && nowMs - ms.pausedAt >= 4 * 60 * 1000) {
        suppressedPausedSlot[slot] = { key: ms.key, posMs: ms.progressMs || 0 };
        trackMusicProgress(null, ms.device || slot, nowMs);
        store.deviceMusic[slot] = null;
        changed = true;
      }
    }
    const ws = store.deviceWatching?.[slot];
    if (ws) {
      if (!ws.isPaused && nowMs - ws.lastSeenAt > 90000) {
        store.deviceWatching[slot] = null;
        changed = true;
      } else if (ws.isPaused && ws.pausedAt && nowMs - ws.pausedAt >= 4 * 60 * 1000) {
        store.deviceWatching[slot] = null;
        changed = true;
      }
    }
  }
  if (store.gamingState && nowMs - store.gamingState.lastSeenAt > 90000) {
    store.gamingState = null;
    changed = true;
  }

  vpsSnapshot = getVpsTelemetry();
  recordDailySnapshot({
    tracks: store.lbStats?.todayScrobbles || 0,
    gameMinutes: Math.round(store.gamingStats?.todayMinutes || 0),
    screenMinutes: Math.round(store.devices?.laptop?.screenTime?.today_minutes || 0),
  });
  flushStoreIfDue();
  if (changed) scheduleBroadcast();
}, 15000);

// Initial ListenBrainz hydration + 60s reconciler
reconcileWithListenBrainz().then(() => scheduleBroadcast());
setInterval(() => {
  reconcileWithListenBrainz().then(() => scheduleBroadcast());
}, 60 * 1000);

// Heartbeat tick for SSE clients
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(": ping\n\n");
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000);

process.on("SIGINT", () => {
  flushStoreNow();
  process.exit(0);
});
process.on("SIGTERM", () => {
  flushStoreNow();
  process.exit(0);
});

server.listen(config.port, config.host, () => {
  console.log(`[presence-hub] listening on http://${config.host}:${config.port}`);
});
