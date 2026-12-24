import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const HUB_ROOT = path.resolve(__dirname, "..");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  try {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const idx = line.indexOf("=");
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (key && !(key in process.env) && val) {
        process.env[key] = val;
      }
    }
  } catch {}
}

loadEnvFile(path.join(HUB_ROOT, ".env"));
loadEnvFile(path.join(HUB_ROOT, ".env.local"));

export const config = {
  port: Number(process.env.PORT || 4100),
  host: process.env.HOST || "127.0.0.1",
  dataDir: path.join(HUB_ROOT, "data"),
  lbUser: (process.env.LISTENBRAINZ_USERNAME || "carbonthecoder").trim(),
  lbToken: (process.env.LISTENBRAINZ_USER_TOKEN || "").trim(),
  discordId: (process.env.DISCORD_USER_ID || "954250474763198494").trim(),
  tmdbApiKey: (process.env.TMDB_API_KEY || "").trim(),
  adminToken: (process.env.PRESENCE_ADMIN_TOKEN || process.env.TELEMETRY_SECRET || "").trim(),
  deviceTokens: {
    laptop: (process.env.PRESENCE_TOKEN_LAPTOP || process.env.TELEMETRY_SECRET || "").trim(),
    windows: (process.env.PRESENCE_TOKEN_WINDOWS || process.env.PRESENCE_TOKEN_LAPTOP || process.env.TELEMETRY_SECRET || "").trim(),
    phone: (process.env.PRESENCE_TOKEN_PHONE || process.env.PRESENCE_TOKEN_ANDROID || process.env.TELEMETRY_SECRET || "").trim(),
    android: (process.env.PRESENCE_TOKEN_ANDROID || process.env.PRESENCE_TOKEN_PHONE || process.env.TELEMETRY_SECRET || "").trim(),
    tv: (process.env.PRESENCE_TOKEN_TV || process.env.TELEMETRY_SECRET || "").trim(),
    linux: (process.env.PRESENCE_TOKEN_LINUX || process.env.TELEMETRY_SECRET || "").trim(),
  },
  corsOrigins: (process.env.CORS_ORIGINS || "https://carbon.is-a.dev,https://ibrahim.is-cool.dev,http://localhost:3000")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
};
