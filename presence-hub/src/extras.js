// Extended presence features: custom expiring status notes, focus timer,
// outbound signed webhooks, daily history snapshots, SVG widget pack, and OpenAPI spec.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { CONNECTOR_SPECS } from "./connectors.js";

const EXTRAS_FILE = path.join(config.dataDir, "extras.json");
const HISTORY_FILE = path.join(config.dataDir, "history.json");

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  return fallback;
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  } catch {}
}

export const extras = readJson(EXTRAS_FILE, {
  note: null,
  focus: null,
  focusStreakDays: 0,
  focusLastDate: "",
  webhooks: [],
});

export const history = readJson(HISTORY_FILE, {});

export function saveExtras() {
  writeJson(EXTRAS_FILE, extras);
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

export function getActiveNote() {
  if (!extras.note) return null;
  if (extras.note.expiresAt && Date.now() > extras.note.expiresAt) {
    extras.note = null;
    saveExtras();
    return null;
  }
  return extras.note;
}

export function setNote({ text, mood = "", ttlMinutes = 120 }) {
  const clean = String(text || "").trim().slice(0, 140);
  if (!clean) {
    extras.note = null;
    saveExtras();
    return null;
  }
  const mins = Math.max(5, Math.min(1440, Number(ttlMinutes) || 120));
  extras.note = {
    text: clean,
    mood: String(mood || "").trim().slice(0, 24),
    createdAt: Date.now(),
    expiresAt: Date.now() + mins * 60 * 1000,
  };
  saveExtras();
  fireWebhooks("note", extras.note);
  return extras.note;
}

export function getActiveFocus() {
  if (!extras.focus) return { active: false, streakDays: extras.focusStreakDays || 0 };
  if (Date.now() >= extras.focus.endsAt) {
    const mins = extras.focus.durationMin || 25;
    recordDailySnapshot({ focusMinutes: mins });
    extras.focus = null;
    saveExtras();
    return { active: false, streakDays: extras.focusStreakDays || 0 };
  }
  const remainingSec = Math.max(0, Math.round((extras.focus.endsAt - Date.now()) / 1000));
  return {
    active: true,
    ...extras.focus,
    remainingSec,
    streakDays: extras.focusStreakDays || 0,
  };
}

export function startFocus({ label = "Focus session", durationMin = 25, mode = "focus" }) {
  const mins = Math.max(5, Math.min(180, Number(durationMin) || 25));
  const today = todayKey();
  if (extras.focusLastDate !== today) {
    const prev = extras.focusLastDate ? Date.parse(extras.focusLastDate) : 0;
    const isConsecutive = prev && Date.now() - prev <= 40 * 3600 * 1000;
    extras.focusStreakDays = isConsecutive ? (extras.focusStreakDays || 0) + 1 : 1;
    extras.focusLastDate = today;
  }
  extras.focus = {
    label: String(label || "Focus session").trim().slice(0, 64),
    mode: mode === "break" ? "break" : "focus",
    durationMin: mins,
    startedAt: Date.now(),
    endsAt: Date.now() + mins * 60 * 1000,
  };
  saveExtras();
  fireWebhooks("focus", extras.focus);
  return getActiveFocus();
}

export function stopFocus() {
  extras.focus = null;
  saveExtras();
  return { active: false, streakDays: extras.focusStreakDays || 0 };
}

export function recordDailySnapshot(delta = {}) {
  const key = todayKey();
  const row = history[key] || { date: key, tracks: 0, gameMinutes: 0, screenMinutes: 0, focusMinutes: 0 };
  if (typeof delta.tracks === "number") row.tracks = Math.max(row.tracks, delta.tracks);
  if (typeof delta.gameMinutes === "number") row.gameMinutes = Math.max(row.gameMinutes, delta.gameMinutes);
  if (typeof delta.screenMinutes === "number") row.screenMinutes = Math.max(row.screenMinutes, delta.screenMinutes);
  if (typeof delta.focusMinutes === "number") row.focusMinutes += delta.focusMinutes;
  history[key] = row;
  // Retain 366 days
  const keys = Object.keys(history).sort();
  while (keys.length > 366) {
    delete history[keys.shift()];
  }
  writeJson(HISTORY_FILE, history);
}

export function getHistory(days = 30) {
  const count = Math.max(1, Math.min(366, Number(days) || 30));
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    out.push(history[d] || { date: d, tracks: 0, gameMinutes: 0, screenMinutes: 0, focusMinutes: 0 });
  }
  return { days: count, entries: out };
}

export function listWebhooks() {
  return (extras.webhooks || []).map(({ secret, ...rest }) => ({ ...rest, hasSecret: Boolean(secret) }));
}

export function addWebhook({ url, events = ["*"], secret = "" }) {
  const safe = String(url || "").trim();
  if (!/^https?:\/\//i.test(safe)) throw new Error("Webhook URL must start with http:// or https://");
  const entry = {
    id: crypto.randomBytes(6).toString("hex"),
    url: safe,
    events: Array.isArray(events) && events.length ? events.map(String) : ["*"],
    secret: String(secret || crypto.randomBytes(12).toString("hex")),
    createdAt: Date.now(),
  };
  extras.webhooks = [...(extras.webhooks || []), entry].slice(-20);
  saveExtras();
  return entry;
}

export function removeWebhook(id) {
  const before = (extras.webhooks || []).length;
  extras.webhooks = (extras.webhooks || []).filter((w) => w.id !== id);
  saveExtras();
  return extras.webhooks.length < before;
}

export function fireWebhooks(eventName, payload) {
  for (const hook of extras.webhooks || []) {
    if (!hook.events.includes("*") && !hook.events.includes(eventName)) continue;
    const body = JSON.stringify({ event: eventName, ts: Date.now(), data: payload });
    const sig = crypto.createHmac("sha256", hook.secret || "").update(body).digest("hex");
    fetch(hook.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-carbon-event": eventName,
        "x-carbon-signature": `sha256=${sig}`,
      },
      body,
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  }
}

function escXml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderWidgetSvg(kind, state) {
  let label = "Status";
  let title = "Offline";
  let sub = "carbon presence";
  const note = getActiveNote();
  const focus = getActiveFocus();

  if (kind === "music" && state.nowPlaying) {
    label = state.nowPlaying.isPaused ? "Paused" : "Listening";
    title = state.nowPlaying.title;
    sub = state.nowPlaying.artist || "Unknown artist";
  } else if (kind === "focus" && focus.active) {
    const mm = String(Math.floor(focus.remainingSec / 60)).padStart(2, "0");
    const ss = String(focus.remainingSec % 60).padStart(2, "0");
    label = focus.mode === "break" ? "Break" : "Focus";
    title = focus.label;
    sub = `${mm}:${ss} remaining`;
  } else if (kind === "note" && note) {
    label = note.mood || "Note";
    title = note.text;
    sub = "expiring status note";
  } else if (kind === "discord" && state.devices?.laptop?.workspaceApp === "Discord") {
    label = "Discord";
    title = state.devices.laptop.workspaceDetail || "Online";
    sub = state.devices.laptop.workspace || "";
  } else if (kind === "devices") {
    const lap = state.devices?.laptop?.isOnline ? "online" : "offline";
    const ph = state.devices?.phone?.battery?.percent != null ? `${state.devices.phone.battery.percent}%` : "offline";
    const tv = state.devices?.tv?.isOnline ? "online" : "offline";
    label = "Devices";
    title = `Laptop ${lap} · Phone ${ph}`;
    sub = `TV ${tv}`;
  } else if (state.activeGame?.name) {
    label = "Playing";
    title = state.activeGame.name;
    sub = "active session";
  } else if (state.nowPlaying) {
    label = "Listening";
    title = state.nowPlaying.title;
    sub = state.nowPlaying.artist || "";
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="88" viewBox="0 0 380 88" role="img" aria-label="${escXml(label)}: ${escXml(title)}">
  <rect width="380" height="88" rx="6" fill="#111111" stroke="#27272a" />
  <rect x="16" y="18" width="6" height="6" fill="#f4f4f5" />
  <text x="29" y="25" fill="#a1a1aa" font-family="ui-monospace, Menlo, monospace" font-size="11">${escXml(label)}</text>
  <text x="16" y="50" fill="#f4f4f5" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="600">${escXml(title.slice(0, 38))}</text>
  <text x="16" y="70" fill="#a1a1aa" font-family="ui-monospace, Menlo, monospace" font-size="11">${escXml(sub.slice(0, 52))}</text>
</svg>`;
}

export function buildOpenApiSpec(baseUrl = "https://your-hub.example.com") {
  const connectorPaths = {};
  for (const spec of CONNECTOR_SPECS) {
    connectorPaths[`/v1/connectors/${spec.id}`] = {
      get: {
        summary: `${spec.name} connector`,
        description: spec.description,
        responses: { "200": { description: "Normalized JSON payload" } },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Carbon Presence Hub API",
      version: "2.0.0",
      description: "Self-hosted cross-device presence backend with optional connectors, expiring notes, focus timer, history snapshots, webhooks, and SVG widgets.",
    },
    servers: [{ url: baseUrl }],
    paths: {
      "/v1/state": { get: { summary: "Live public presence state", responses: { "200": { description: "Current presence JSON" } } } },
      "/v1/ingest": { post: { summary: "Push device telemetry (requires x-device-token)", responses: { "200": { description: "Updated" } } } },
      "/v1/connectors": { get: { summary: "List all optional connectors and configuration status", responses: { "200": { description: "Connector list" } } } },
      "/v1/note": {
        get: { summary: "Read active expiring status note", responses: { "200": { description: "Active note or null" } } },
        post: { summary: "Set expiring status note (admin token)", responses: { "200": { description: "Saved note" } } },
        delete: { summary: "Clear active status note (admin token)", responses: { "200": { description: "Cleared" } } },
      },
      "/v1/focus": {
        get: { summary: "Read active focus / Pomodoro session", responses: { "200": { description: "Focus state" } } },
        post: { summary: "Start focus session (admin token)", responses: { "200": { description: "Started focus state" } } },
        delete: { summary: "Stop focus session (admin token)", responses: { "200": { description: "Stopped" } } },
      },
      "/v1/history": { get: { summary: "Daily historical snapshots (?days=30)", responses: { "200": { description: "Daily entries" } } } },
      "/v1/webhooks": {
        get: { summary: "List outbound webhooks (admin token)", responses: { "200": { description: "Webhooks list" } } },
        post: { summary: "Register webhook (admin token)", responses: { "201": { description: "Created webhook" } } },
      },
      "/v1/widgets/{kind}.svg": { get: { summary: "SVG embed card (music, discord, focus, note, devices)", responses: { "200": { description: "image/svg+xml" } } } },
      "/v1/openapi.json": { get: { summary: "OpenAPI 3.1 specification", responses: { "200": { description: "OpenAPI JSON" } } } },
      ...connectorPaths,
    },
  };
}
