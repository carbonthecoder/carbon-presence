// Optional third-party presence connectors for Carbon Presence Hub.
// Every connector is opt-in via .env (or safe public query overrides),
// cached in memory, and isolated so upstream failures never impact /v1/state.

import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { config } from "./config.js";
import { fireWebhooks } from "./extras.js";

const CACHE_FILE = path.join(config.dataDir, "connector_cache.json");
const CONFIG_FILE = path.join(config.dataDir, "connectors.json");
const DEFAULT_TTL_MS = 5 * 60 * 1000;

function readJsonFile(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  return fallback;
}

function writeJsonFile(file, data) {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  } catch {}
}

// Persistent runtime connector config: overrides .env without restarting PM2/Docker
const RUNTIME_CFG = readJsonFile(CONFIG_FILE, {
  env: {},
  visibility: {},
  customJson: { url: "", path: "", label: "Custom JSON" },
  customRss: { url: "", limit: 5, label: "Custom RSS" },
});

// Persistent stale-while-revalidate cache
const CACHE = new Map(Object.entries(readJsonFile(CACHE_FILE, {})));
let cacheSaveTimer = null;
function scheduleCacheSave() {
  if (cacheSaveTimer) return;
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    const obj = {};
    for (const [k, v] of CACHE.entries()) {
      obj[k] = v;
    }
    writeJsonFile(CACHE_FILE, obj);
  }, 1500);
}

export function getConnectorConfig() {
  return {
    env: RUNTIME_CFG.env || {},
    visibility: RUNTIME_CFG.visibility || {},
    customJson: RUNTIME_CFG.customJson || { url: "", path: "", label: "Custom JSON" },
    customRss: RUNTIME_CFG.customRss || { url: "", limit: 5, label: "Custom RSS" },
  };
}

export function saveConnectorConfig(patch = {}) {
  if (patch.env && typeof patch.env === "object") {
    RUNTIME_CFG.env = { ...(RUNTIME_CFG.env || {}) };
    for (const [k, v] of Object.entries(patch.env)) {
      if (typeof v === "string") RUNTIME_CFG.env[k] = v.trim();
    }
  }
  if (patch.visibility && typeof patch.visibility === "object") {
    RUNTIME_CFG.visibility = { ...(RUNTIME_CFG.visibility || {}) };
    for (const [k, v] of Object.entries(patch.visibility)) {
      if (typeof v === "boolean") RUNTIME_CFG.visibility[k] = v;
    }
  }
  if (patch.customJson && typeof patch.customJson === "object") {
    RUNTIME_CFG.customJson = {
      url: String(patch.customJson.url || "").trim(),
      path: String(patch.customJson.path || "").trim(),
      label: String(patch.customJson.label || "Custom JSON").trim().slice(0, 48),
    };
  }
  if (patch.customRss && typeof patch.customRss === "object") {
    RUNTIME_CFG.customRss = {
      url: String(patch.customRss.url || "").trim(),
      limit: Math.max(1, Math.min(20, Number(patch.customRss.limit) || 5)),
      label: String(patch.customRss.label || "Custom RSS").trim().slice(0, 48),
    };
  }
  writeJsonFile(CONFIG_FILE, RUNTIME_CFG);
  return getConnectorConfig();
}

export function isConnectorPublic(id) {
  if (RUNTIME_CFG.visibility && typeof RUNTIME_CFG.visibility[id] === "boolean") {
    return RUNTIME_CFG.visibility[id];
  }
  return true;
}

function readEnv(key) {
  const override = RUNTIME_CFG.env?.[key];
  if (typeof override === "string" && override.trim()) return override.trim();
  return String(process.env[key] || "").trim();
}

async function fetchJson(url, opts = {}, timeoutMs = 6000) {
  const res = await fetch(url, {
    ...opts,
    headers: {
      "User-Agent": "carbon-presence-hub/1.0",
      Accept: "application/json",
      ...(opts.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Upstream HTTP ${res.status}`);
  return res.json();
}

async function fetchText(url, timeoutMs = 6000) {
  const res = await fetch(url, {
    headers: { "User-Agent": "carbon-presence-hub/1.0" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Upstream HTTP ${res.status}`);
  return res.text();
}

function getTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return "";
  return m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
}

function stripHtml(str) {
  return String(str || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function safeParam(val, maxLen = 80) {
  return String(val || "")
    .trim()
    .replace(/[^a-zA-Z0-9._,@:/\-+ ]/g, "")
    .slice(0, maxLen);
}

function connectorSignature(id, data) {
  try {
    if (id === "uptime") {
      return (data.monitors || []).map((m) => `${m.url}:${m.up ? 1 : 0}:${m.sslDaysLeft !== null && m.sslDaysLeft < 14 ? "ssl" : "ok"}`).join("|");
    }
    if (id === "duolingo") return `${data.streak}:${data.totalXp}`;
    if (id === "letterboxd") return data.recent?.[0]?.title || "";
    if (id === "github") return data.recentEvents?.[0]?.createdAt || "";
    if (id === "steam") return data.currentGame || "";
    if (id === "calendar") return data.status || "";
    const copy = { ...data };
    delete copy.updatedAt;
    delete copy.cached;
    delete copy.stale;
    return JSON.stringify(copy).slice(0, 400);
  } catch {
    return "";
  }
}

async function cached(key, ttlMs, loader) {
  const now = Date.now();
  const hit = CACHE.get(key);
  if (hit && hit.expiresAt > now) {
    return { ...hit.data, cached: true, stale: false };
  }
  const connectorId = key.split(":")[0];
  try {
    const data = await loader();
    const prevSig = hit?.sig || "";
    const nextSig = connectorSignature(connectorId, data);
    CACHE.set(key, { data, expiresAt: now + ttlMs, sig: nextSig, storedAt: now });
    scheduleCacheSave();
    if (prevSig && nextSig && prevSig !== nextSig) {
      fireWebhooks(`connector:${connectorId}`, data);
      if (connectorId === "uptime") {
        const down = (data.monitors || []).filter((m) => !m.up);
        const lowSsl = (data.monitors || []).filter((m) => typeof m.sslDaysLeft === "number" && m.sslDaysLeft < 14);
        if (down.length || lowSsl.length) {
          fireWebhooks("uptime:alert", { down, lowSsl });
        }
      }
    }
    return { ...data, cached: false, stale: false };
  } catch (err) {
    if (hit && hit.data) {
      return {
        ...hit.data,
        cached: true,
        stale: true,
        staleError: String(err?.message || err || "Upstream failed"),
      };
    }
    throw err;
  }
}

function checkTlsExpiryDays(hostname) {
  return new Promise((resolve) => {
    try {
      const sock = tls.connect(
        { host: hostname, port: 443, servername: hostname, timeout: 4000 },
        () => {
          const cert = sock.getPeerCertificate();
          sock.end();
          if (cert && cert.valid_to) {
            const ms = Date.parse(cert.valid_to) - Date.now();
            resolve(Math.round(ms / 86400000));
          } else {
            resolve(null);
          }
        }
      );
      sock.on("error", () => resolve(null));
      sock.on("timeout", () => {
        sock.destroy();
        resolve(null);
      });
    } catch {
      resolve(null);
    }
  });
}

export const CONNECTOR_SPECS = [
  // Media & reading
  { id: "anilist", category: "media", name: "AniList", env: ["ANILIST_USERNAME"], ttlSec: 300, description: "Currently watching anime, episodes watched, and completed count.", allowsUserOverride: true },
  { id: "mal", category: "media", name: "MyAnimeList", env: ["MAL_USERNAME"], ttlSec: 600, description: "Anime and manga watch counts, episodes, and mean scores via Jikan.", allowsUserOverride: true },
  { id: "kitsu", category: "media", name: "Kitsu", env: ["KITSU_USERNAME"], ttlSec: 600, description: "Anime and manga profile counts from Kitsu public API.", allowsUserOverride: true },
  { id: "letterboxd", category: "media", name: "Letterboxd", env: ["LETTERBOXD_USERNAME"], ttlSec: 600, description: "Recent films, star ratings, watch dates, and diary links.", allowsUserOverride: true },
  { id: "trakt", category: "media", name: "Trakt", env: ["TRAKT_CLIENT_ID", "TRAKT_USERNAME"], ttlSec: 120, description: "Currently watching TV show or movie and recent watch history.", allowsUserOverride: false },
  { id: "goodreads", category: "media", name: "Goodreads", env: ["GOODREADS_RSS_URL"], ttlSec: 900, description: "Currently reading and recently finished books from your RSS shelf.", allowsUserOverride: false },
  { id: "lastfm", category: "media", name: "Last.fm", env: ["LASTFM_API_KEY", "LASTFM_USERNAME"], ttlSec: 120, description: "Recent scrobbles and total playcount mirror alongside ListenBrainz.", allowsUserOverride: false },
  { id: "podcast", category: "media", name: "Podcast feed", env: ["PODCAST_RSS_URL"], ttlSec: 900, description: "Latest episodes from a public podcast RSS or Pocket Casts feed.", allowsUserOverride: false },

  // Coding & builders
  { id: "github", category: "coding", name: "GitHub", env: ["GITHUB_USERNAME"], ttlSec: 300, description: "Public repos, followers, and latest push or pull request events.", allowsUserOverride: true },
  { id: "gitlab", category: "coding", name: "GitLab", env: ["GITLAB_USERNAME"], ttlSec: 300, description: "Public profile stats and recent events from GitLab.", allowsUserOverride: true },
  { id: "forgejo", category: "coding", name: "Forgejo / Codeberg", env: ["FORGEJO_BASE_URL", "FORGEJO_USERNAME"], ttlSec: 300, description: "Repos and activity heatmap from Forgejo, Gitea, or Codeberg.", allowsUserOverride: false },
  { id: "leetcode", category: "coding", name: "LeetCode", env: ["LEETCODE_USERNAME"], ttlSec: 600, description: "Solved counts by difficulty, contest ranking, and streak.", allowsUserOverride: true },
  { id: "codeforces", category: "coding", name: "Codeforces", env: ["CODEFORCES_HANDLE"], ttlSec: 600, description: "Current rating, rank, max rating, and latest submission language.", allowsUserOverride: true },
  { id: "wakatime", category: "coding", name: "WakaTime", env: ["WAKATIME_API_KEY"], ttlSec: 600, description: "Coding hours from the last 7 days and top languages.", allowsUserOverride: false },
  { id: "hackatime", category: "coding", name: "Hackatime", env: ["HACKATIME_BASE_URL", "HACKATIME_API_KEY"], ttlSec: 600, description: "Open-source WakaTime-compatible coding time and languages.", allowsUserOverride: false },
  { id: "npm", category: "coding", name: "npm downloads", env: ["NPM_PACKAGES"], ttlSec: 1800, description: "Last-month download counts for any comma-separated npm packages.", allowsUserOverride: false },
  { id: "pypi", category: "coding", name: "PyPI downloads", env: ["PYPI_PACKAGES"], ttlSec: 1800, description: "Last-month download counts for Python packages via pypistats.", allowsUserOverride: false },
  { id: "crates", category: "coding", name: "Crates.io", env: ["CRATES_LIST"], ttlSec: 1800, description: "Total and recent download counts for Rust crates.", allowsUserOverride: false },
  { id: "uptime", category: "coding", name: "Uptime & SSL", env: ["UPTIME_URLS"], ttlSec: 120, description: "Live HTTP status, latency, and TLS certificate expiry days.", allowsUserOverride: false },

  // Games & sports
  { id: "steam", category: "games", name: "Steam", env: ["STEAM_API_KEY", "STEAM_ID"], ttlSec: 120, description: "Current game status and recently played Steam games.", allowsUserOverride: false },
  { id: "chess", category: "games", name: "Chess.com / Lichess", env: ["CHESSCOM_USERNAME", "LICHESS_USERNAME"], ttlSec: 300, description: "Rapid, blitz, and bullet ratings across both chess platforms.", allowsUserOverride: true },
  { id: "minecraft", category: "games", name: "Minecraft server", env: ["MINECRAFT_HOST"], ttlSec: 60, description: "Online player count, max slots, version, and MOTD for a server.", allowsUserOverride: false },
  { id: "sports", category: "games", name: "Live sports", env: ["SPORTS_LEAGUE"], ttlSec: 90, description: "Live and scheduled match scores and clocks via ESPN public feed.", allowsUserOverride: false },

  // Life, habits & feeds
  { id: "duolingo", category: "life", name: "Duolingo", env: ["DUOLINGO_USERNAME"], ttlSec: 600, description: "Daily streak, total XP, and active language courses.", allowsUserOverride: true },
  { id: "monkeytype", category: "life", name: "Monkeytype", env: ["MONKEYTYPE_USERNAME"], ttlSec: 600, description: "Completed tests, typing time, and personal best WPM and accuracy.", allowsUserOverride: true },
  { id: "bluesky", category: "life", name: "Bluesky", env: ["BLUESKY_HANDLE"], ttlSec: 300, description: "Profile summary, follower counts, and latest short post.", allowsUserOverride: true },
  { id: "mastodon", category: "life", name: "Mastodon", env: ["MASTODON_INSTANCE", "MASTODON_USER"], ttlSec: 300, description: "Fediverse profile stats and latest public status.", allowsUserOverride: false },
  { id: "rss", category: "life", name: "RSS / Atom blog", env: ["RSS_FEED_URL"], ttlSec: 600, description: "Latest blog posts, Substack essays, or changelog entries.", allowsUserOverride: false },
  { id: "calendar", category: "life", name: "Calendar busy/free", env: ["CALENDAR_ICS_URL"], ttlSec: 300, description: "Reads an .ics feed and exposes only Free or Busy without titles.", allowsUserOverride: false },
  { id: "weather", category: "life", name: "Weather", env: ["WEATHER_LAT", "WEATHER_LON"], ttlSec: 600, description: "Current temperature, wind speed, and condition code via Open-Meteo.", allowsUserOverride: false },
  { id: "localtime", category: "life", name: "Local time & sun", env: ["TIMEZONE"], ttlSec: 30, description: "Local clock, weekday, UTC offset, and daylight flag without GPS.", allowsUserOverride: false },
  { id: "crypto", category: "life", name: "Crypto", env: ["CRYPTO_IDS"], ttlSec: 120, description: "Live USD prices and 24-hour percent change via CoinGecko.", allowsUserOverride: false },
  { id: "custom-json", category: "life", name: "Custom JSON", env: ["CUSTOM_JSON_URL"], ttlSec: 180, description: "Fetch any public JSON URL and extract a field using dot notation.", allowsUserOverride: false },
  { id: "custom-rss", category: "life", name: "Custom RSS / Atom", env: ["CUSTOM_RSS_URL"], ttlSec: 600, description: "Parse any public RSS or Atom feed without writing code.", allowsUserOverride: false },

  // Expanded gaming & competitive
  { id: "roblox", category: "games", name: "Roblox", env: ["ROBLOX_USER_ID"], ttlSec: 60, description: "Online status, display name, and current game location.", allowsUserOverride: true },
  { id: "opendota", category: "games", name: "OpenDota", env: ["OPENDOTA_ACCOUNT_ID"], ttlSec: 300, description: "Dota 2 rank tier, wins, losses, and recent match summary.", allowsUserOverride: true },
  { id: "speedrun", category: "games", name: "Speedrun.com", env: ["SPEEDRUN_USERNAME"], ttlSec: 600, description: "Personal bests, rankings, and recent verified runs.", allowsUserOverride: true },
  { id: "modrinth", category: "games", name: "Modrinth", env: ["MODRINTH_USERNAME"], ttlSec: 600, description: "Minecraft mod or plugin projects, downloads, and followers.", allowsUserOverride: true },
  { id: "retroachievements", category: "games", name: "RetroAchievements", env: ["RA_USERNAME", "RA_API_KEY"], ttlSec: 300, description: "Total points, rank, and recently unlocked retro achievements.", allowsUserOverride: false },
  { id: "faceit", category: "games", name: "Faceit", env: ["FACEIT_NICKNAME", "FACEIT_API_KEY"], ttlSec: 300, description: "CS2 Elo, skill level, and matches played.", allowsUserOverride: false },

  // Expanded media & creators
  { id: "youtube", category: "media", name: "YouTube channel", env: ["YOUTUBE_CHANNEL_ID"], ttlSec: 600, description: "Latest uploaded videos via YouTube public Atom feed.", allowsUserOverride: true },
  { id: "soundcloud", category: "media", name: "SoundCloud feed", env: ["SOUNDCLOUD_RSS_URL"], ttlSec: 900, description: "Latest tracks from a public SoundCloud RSS feed.", allowsUserOverride: false },
  { id: "openlibrary", category: "media", name: "OpenLibrary", env: ["OPENLIBRARY_USERNAME"], ttlSec: 900, description: "Currently reading and already read book shelves.", allowsUserOverride: true },
  { id: "simkl", category: "media", name: "Simkl", env: ["SIMKL_CLIENT_ID", "SIMKL_USER_TOKEN"], ttlSec: 600, description: "Anime, TV, and movie watch totals from Simkl.", allowsUserOverride: false },
  { id: "bangumi", category: "media", name: "Bangumi", env: ["BANGUMI_USERNAME"], ttlSec: 600, description: "Bangumi anime, manga, and game profile summary.", allowsUserOverride: true },

  // Expanded builders & writers
  { id: "stackoverflow", category: "coding", name: "StackOverflow", env: ["STACKOVERFLOW_USER_ID"], ttlSec: 600, description: "Reputation, gold/silver/bronze badges, and profile stats.", allowsUserOverride: true },
  { id: "devto", category: "coding", name: "Dev.to", env: ["DEVTO_USERNAME"], ttlSec: 600, description: "Latest published articles, reactions, and reading times.", allowsUserOverride: true },
  { id: "hackernews", category: "coding", name: "Hacker News", env: ["HACKERNEWS_USERNAME"], ttlSec: 600, description: "Karma and total submitted stories/comments.", allowsUserOverride: true },
  { id: "dockerhub", category: "coding", name: "Docker Hub", env: ["DOCKERHUB_NAMESPACE"], ttlSec: 900, description: "Public container repositories, pull counts, and stars.", allowsUserOverride: true },
  { id: "huggingface", category: "coding", name: "Hugging Face", env: ["HUGGINGFACE_USERNAME"], ttlSec: 900, description: "Public models, datasets, and total downloads.", allowsUserOverride: true },
  { id: "codestats", category: "coding", name: "Code::Stats", env: ["CODESTATS_USERNAME"], ttlSec: 600, description: "Total coding XP, level, and top languages.", allowsUserOverride: true },

  // Expanded social, environment & utility
  { id: "discord-invite", category: "life", name: "Discord invite", env: ["DISCORD_INVITE_CODE"], ttlSec: 180, description: "Live member and online counts for any public invite.", allowsUserOverride: true },
  { id: "reddit", category: "life", name: "Reddit", env: ["REDDIT_USERNAME"], ttlSec: 600, description: "Link/comment karma and latest public posts.", allowsUserOverride: true },
  { id: "air-quality", category: "life", name: "Air quality (AQI)", env: ["WEATHER_LAT", "WEATHER_LON"], ttlSec: 600, description: "US AQI, PM2.5, PM10, and UV index via Open-Meteo.", allowsUserOverride: false },
  { id: "astronomy", category: "life", name: "Sun & moon", env: ["WEATHER_LAT", "WEATHER_LON"], ttlSec: 1800, description: "Sunrise, sunset, and calculated moon phase without an API key.", allowsUserOverride: false },
  { id: "fx", category: "life", name: "FX exchange rates", env: ["FX_BASE"], ttlSec: 1800, description: "Live currency exchange rates via Frankfurter API.", allowsUserOverride: false },

  // Wave 3 — creators, writing, dev & live checks
  { id: "twitch", category: "media", name: "Twitch", env: ["TWITCH_USERNAME"], ttlSec: 90, description: "Live stream status, game, and uptime via public check or Helix.", allowsUserOverride: true },
  { id: "medium", category: "media", name: "Medium", env: ["MEDIUM_USERNAME"], ttlSec: 900, description: "Latest published Medium stories via public RSS.", allowsUserOverride: true },
  { id: "substack", category: "media", name: "Substack", env: ["SUBSTACK_SUBDOMAIN"], ttlSec: 900, description: "Latest newsletter posts from a Substack publication RSS.", allowsUserOverride: true },
  { id: "hashnode", category: "coding", name: "Hashnode", env: ["HASHNODE_HOST"], ttlSec: 900, description: "Latest engineering posts from a Hashnode blog.", allowsUserOverride: true },
  { id: "npm-user", category: "coding", name: "npm author", env: ["NPM_USERNAME"], ttlSec: 1800, description: "Published package list and count for an npm maintainer.", allowsUserOverride: true },
  { id: "github-top", category: "coding", name: "GitHub top repos", env: ["GITHUB_USERNAME"], ttlSec: 600, description: "Highest-starred public repositories for a GitHub user.", allowsUserOverride: true },
  { id: "http-ping", category: "coding", name: "HTTP ping", env: ["PING_URL"], ttlSec: 60, description: "Single-endpoint status code and response latency check.", allowsUserOverride: false },
  { id: "lichess-puzzle", category: "games", name: "Lichess puzzle", env: ["LICHESS_USERNAME"], ttlSec: 600, description: "Puzzle rating, solved count, and current daily puzzle.", allowsUserOverride: true },
  { id: "wikipedia", category: "life", name: "Wikipedia", env: ["WIKIPEDIA_USERNAME"], ttlSec: 1800, description: "Total edit count and account creation date on English Wikipedia.", allowsUserOverride: true },
  { id: "producthunt", category: "life", name: "Product Hunt", env: ["PRODUCTHUNT_FEED_URL"], ttlSec: 1800, description: "Latest product launches from a Product Hunt RSS feed.", allowsUserOverride: false },

  // Wave 4 — package registries, status pages & public feeds
  { id: "codepen", category: "coding", name: "CodePen", env: ["CODEPEN_USERNAME"], ttlSec: 900, description: "Latest public pens from a CodePen RSS feed.", allowsUserOverride: true },
  { id: "rubygems", category: "coding", name: "RubyGems", env: ["RUBYGEMS_NAME"], ttlSec: 1800, description: "Total downloads and latest version for a Ruby gem.", allowsUserOverride: true },
  { id: "packagist", category: "coding", name: "Packagist", env: ["PACKAGIST_PACKAGE"], ttlSec: 1800, description: "Total and monthly downloads for a PHP Composer package.", allowsUserOverride: true },
  { id: "homebrew", category: "coding", name: "Homebrew", env: ["HOMEBREW_FORMULA"], ttlSec: 1800, description: "30-day install analytics for a Homebrew formula.", allowsUserOverride: true },
  { id: "nuget", category: "coding", name: "NuGet", env: ["NUGET_PACKAGE"], ttlSec: 1800, description: "Total downloads and latest version for a .NET NuGet package.", allowsUserOverride: true },
  { id: "github-status", category: "coding", name: "GitHub status", env: [], ttlSec: 120, description: "Live GitHub service status indicator and description.", allowsUserOverride: false },
  { id: "cloudflare-status", category: "coding", name: "Cloudflare status", env: [], ttlSec: 120, description: "Live Cloudflare service status indicator and description.", allowsUserOverride: false },
  { id: "minecraft-bedrock", category: "games", name: "Minecraft Bedrock", env: ["MINECRAFT_BEDROCK_HOST"], ttlSec: 60, description: "Online players, version, and MOTD for a Bedrock server.", allowsUserOverride: false },
  { id: "lichess-tv", category: "games", name: "Lichess TV", env: [], ttlSec: 60, description: "Currently featured live Lichess TV channels and players.", allowsUserOverride: false },
  { id: "lobsters", category: "life", name: "Lobsters", env: [], ttlSec: 600, description: "Latest front-page technology stories from Lobste.rs.", allowsUserOverride: false },
  { id: "nasa-apod", category: "life", name: "NASA APOD", env: ["NASA_API_KEY"], ttlSec: 3600, description: "NASA Astronomy Picture of the Day (uses DEMO_KEY by default).", allowsUserOverride: false },
  { id: "archive-org", category: "media", name: "Internet Archive", env: ["ARCHIVE_USERNAME"], ttlSec: 1800, description: "Recent uploaded items from an Archive.org creator account.", allowsUserOverride: true },
];

export function listConnectors() {
  return CONNECTOR_SPECS.map((spec) => {
    const configured =
      spec.id === "localtime" ||
      (spec.id === "custom-json" && Boolean(RUNTIME_CFG.customJson?.url || readEnv("CUSTOM_JSON_URL"))) ||
      (spec.id === "custom-rss" && Boolean(RUNTIME_CFG.customRss?.url || readEnv("CUSTOM_RSS_URL"))) ||
      spec.env.some((k) => Boolean(readEnv(k)));
    return {
      id: spec.id,
      category: spec.category,
      name: spec.name,
      description: spec.description,
      endpoint: `/v1/connectors/${spec.id}`,
      svgEndpoint: `/v1/connectors/${spec.id}.svg`,
      env: spec.env,
      configured,
      public: isConnectorPublic(spec.id),
      ttlSec: spec.ttlSec,
      allowsUserOverride: spec.allowsUserOverride,
    };
  });
}

async function fetchAnilist(user) {
  const query = `
    query ($name: String) {
      User(name: $name) {
        name
        statistics { anime { count episodesWatched minutesWatched meanScore } }
      }
      MediaListCollection(userName: $name, type: ANIME, status: CURRENT, sort: UPDATED_TIME_DESC) {
        lists {
          entries {
            progress
            media { title { romaji english } episodes siteUrl coverImage { large } }
          }
        }
      }
    }
  `;
  const json = await fetchJson("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { name: user } }),
  });
  const stats = json?.data?.User?.statistics?.anime || null;
  const watching = (json?.data?.MediaListCollection?.lists?.[0]?.entries || []).slice(0, 6).map((e) => ({
    title: e.media?.title?.english || e.media?.title?.romaji || "",
    progress: e.progress || 0,
    episodes: e.media?.episodes || null,
    url: e.media?.siteUrl || "",
    cover: e.media?.coverImage?.large || "",
  }));
  return { connector: "anilist", user, stats, watching, updatedAt: new Date().toISOString() };
}

async function fetchMal(user) {
  const json = await fetchJson(`https://api.jikan.moe/v4/users/${encodeURIComponent(user)}/statistics`);
  return { connector: "mal", user, anime: json?.data?.anime || null, manga: json?.data?.manga || null, updatedAt: new Date().toISOString() };
}

async function fetchKitsu(user) {
  const json = await fetchJson(`https://kitsu.io/api/edge/users?filter[name]=${encodeURIComponent(user)}`);
  const u = json?.data?.[0]?.attributes;
  if (!u) throw new Error("Kitsu user not found");
  return {
    connector: "kitsu",
    user: u.name || user,
    about: u.about || "",
    lifeSpentOnAnimeMin: u.lifeSpentOnAnime ?? 0,
    followersCount: u.followersCount ?? 0,
    updatedAt: new Date().toISOString(),
  };
}

async function fetchLetterboxd(user) {
  const xml = await fetchText(`https://letterboxd.com/${encodeURIComponent(user)}/rss/`);
  const recent = xml.split(/<item>/i).slice(1, 7).map((chunk) => ({
    title: getTag(chunk, "letterboxd:filmTitle") || getTag(chunk, "title"),
    year: getTag(chunk, "letterboxd:filmYear") ? Number(getTag(chunk, "letterboxd:filmYear")) : null,
    rating: getTag(chunk, "letterboxd:memberRating") ? Number(getTag(chunk, "letterboxd:memberRating")) : null,
    watchedDate: getTag(chunk, "letterboxd:watchedDate") || null,
    url: getTag(chunk, "link") || "",
  }));
  return { connector: "letterboxd", user, recent, updatedAt: new Date().toISOString() };
}

async function fetchTrakt() {
  const clientId = readEnv("TRAKT_CLIENT_ID");
  const user = readEnv("TRAKT_USERNAME");
  if (!clientId || !user) throw new Error("Set TRAKT_CLIENT_ID and TRAKT_USERNAME in .env");
  const headers = { "trakt-api-version": "2", "trakt-api-key": clientId };
  const [watching, history] = await Promise.all([
    fetchJson(`https://api.trakt.tv/users/${encodeURIComponent(user)}/watching`, { headers }).catch(() => null),
    fetchJson(`https://api.trakt.tv/users/${encodeURIComponent(user)}/history?limit=6`, { headers }).catch(() => []),
  ]);
  return {
    connector: "trakt",
    user,
    watching: watching && watching.type ? {
      type: watching.type,
      title: watching.movie?.title || watching.show?.title || "",
      episode: watching.episode ? `S${watching.episode.season}E${watching.episode.number} ${watching.episode.title || ""}`.trim() : null,
    } : null,
    recent: (Array.isArray(history) ? history : []).map((h) => ({
      type: h.type,
      title: h.movie?.title || h.show?.title || "",
      episode: h.episode ? `S${h.episode.season}E${h.episode.number}` : null,
      watchedAt: h.watched_at || "",
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchRssItems(url, max = 6) {
  const xml = await fetchText(url);
  const isAtom = /<entry[\s>]/i.test(xml);
  const blocks = xml.split(isAtom ? /<entry[\s>]/i : /<item[\s>]/i).slice(1, max + 1);
  return blocks.map((chunk) => ({
    title: stripHtml(getTag(chunk, "title")),
    url: getTag(chunk, "link") || (chunk.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || ""),
    date: getTag(chunk, "pubDate") || getTag(chunk, "published") || getTag(chunk, "updated") || "",
    summary: stripHtml(getTag(chunk, "description") || getTag(chunk, "summary")).slice(0, 180),
  }));
}

async function fetchLastfm() {
  const key = readEnv("LASTFM_API_KEY");
  const user = readEnv("LASTFM_USERNAME");
  if (!key || !user) throw new Error("Set LASTFM_API_KEY and LASTFM_USERNAME in .env");
  const json = await fetchJson(
    `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(user)}&api_key=${encodeURIComponent(key)}&format=json&limit=8`
  );
  const list = json?.recenttracks?.track || [];
  return {
    connector: "lastfm",
    user,
    recent: list.map((t) => ({
      title: t.name || "",
      artist: t.artist?.["#text"] || "",
      album: t.album?.["#text"] || "",
      nowPlaying: t?.["@attr"]?.nowplaying === "true",
      ts: t.date?.uts ? Number(t.date.uts) * 1000 : null,
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchGithub(user) {
  const headers = {};
  const token = readEnv("GITHUB_TOKEN");
  if (token) headers.Authorization = `Bearer ${token}`;
  const [profile, events] = await Promise.all([
    fetchJson(`https://api.github.com/users/${encodeURIComponent(user)}`, { headers }),
    fetchJson(`https://api.github.com/users/${encodeURIComponent(user)}/events/public?per_page=6`, { headers }),
  ]);
  return {
    connector: "github",
    user: profile.login || user,
    publicRepos: profile.public_repos ?? 0,
    followers: profile.followers ?? 0,
    recentEvents: (Array.isArray(events) ? events : []).slice(0, 6).map((e) => ({
      type: e.type,
      repo: e.repo?.name || "",
      createdAt: e.created_at || "",
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchGitlab(user) {
  const users = await fetchJson(`https://gitlab.com/api/v4/users?username=${encodeURIComponent(user)}`);
  const u = users?.[0];
  if (!u) throw new Error("GitLab user not found");
  const events = await fetchJson(`https://gitlab.com/api/v4/users/${u.id}/events?per_page=6`).catch(() => []);
  return {
    connector: "gitlab",
    user: u.username || user,
    name: u.name || "",
    state: u.state || "",
    recentEvents: (Array.isArray(events) ? events : []).slice(0, 6).map((e) => ({
      action: e.action_name || "",
      targetType: e.target_type || "",
      createdAt: e.created_at || "",
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchForgejo() {
  const base = readEnv("FORGEJO_BASE_URL").replace(/\/+$/, "");
  const user = readEnv("FORGEJO_USERNAME");
  if (!base || !user) throw new Error("Set FORGEJO_BASE_URL and FORGEJO_USERNAME in .env");
  const [profile, repos] = await Promise.all([
    fetchJson(`${base}/api/v1/users/${encodeURIComponent(user)}`),
    fetchJson(`${base}/api/v1/users/${encodeURIComponent(user)}/repos?limit=8&sort=updated`).catch(() => []),
  ]);
  return {
    connector: "forgejo",
    instance: base,
    user: profile.login || user,
    followers: profile.followers_count ?? 0,
    repos: (Array.isArray(repos) ? repos : []).map((r) => ({
      name: r.name || "",
      stars: r.stars_count ?? 0,
      language: r.language || "",
      updatedAt: r.updated_at || "",
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchLeetcode(user) {
  const query = `
    query ($username: String!) {
      matchedUser(username: $username) {
        username
        profile { ranking }
        submitStatsGlobal {
          acSubmissionNum { difficulty count }
        }
      }
    }
  `;
  const json = await fetchJson("https://leetcode.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { username: user } }),
  });
  const mu = json?.data?.matchedUser;
  if (!mu) throw new Error("LeetCode user not found");
  const stats = {};
  for (const row of mu.submitStatsGlobal?.acSubmissionNum || []) {
    stats[String(row.difficulty).toLowerCase()] = row.count;
  }
  return {
    connector: "leetcode",
    user: mu.username || user,
    ranking: mu.profile?.ranking ?? null,
    solved: stats,
    updatedAt: new Date().toISOString(),
  };
}

async function fetchCodeforces(handle) {
  const [info, status] = await Promise.all([
    fetchJson(`https://codeforces.com/api/user.info?handles=${encodeURIComponent(handle)}`),
    fetchJson(`https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=5`).catch(() => ({ result: [] })),
  ]);
  const u = info?.result?.[0];
  if (!u) throw new Error("Codeforces handle not found");
  return {
    connector: "codeforces",
    user: u.handle || handle,
    rating: u.rating ?? null,
    maxRating: u.maxRating ?? null,
    rank: u.rank || "",
    recentSubmissions: (status?.result || []).map((s) => ({
      problem: s.problem?.name || "",
      language: s.programmingLanguage || "",
      verdict: s.verdict || "",
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchWakatimeLike(connectorId, baseUrl, apiKey) {
  const auth = Buffer.from(`${apiKey}:`).toString("base64");
  const json = await fetchJson(`${baseUrl.replace(/\/+$/, "")}/api/v1/users/current/stats/last_7_days`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  const d = json?.data || {};
  return {
    connector: connectorId,
    totalText: d.human_readable_total || "",
    dailyAvgText: d.human_readable_daily_average || "",
    languages: (d.languages || []).slice(0, 6).map((l) => ({
      name: l.name,
      percent: l.percent,
      text: l.text,
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchNpm(pkgsCsv) {
  const list = pkgsCsv.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
  const packages = await Promise.all(
    list.map(async (name) => {
      try {
        const j = await fetchJson(`https://api.npmjs.org/downloads/point/last-month/${encodeURIComponent(name)}`);
        return { name, lastMonth: j.downloads ?? 0 };
      } catch {
        return { name, lastMonth: null };
      }
    })
  );
  return { connector: "npm", packages, updatedAt: new Date().toISOString() };
}

async function fetchPypi(pkgsCsv) {
  const list = pkgsCsv.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
  const packages = await Promise.all(
    list.map(async (name) => {
      try {
        const j = await fetchJson(`https://pypistats.org/api/packages/${encodeURIComponent(name)}/recent`);
        return { name, lastMonth: j?.data?.last_month ?? 0, lastWeek: j?.data?.last_week ?? 0 };
      } catch {
        return { name, lastMonth: null };
      }
    })
  );
  return { connector: "pypi", packages, updatedAt: new Date().toISOString() };
}

async function fetchCrates(cratesCsv) {
  const list = cratesCsv.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
  const crates = await Promise.all(
    list.map(async (name) => {
      try {
        const j = await fetchJson(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`);
        return {
          name,
          downloads: j?.crate?.downloads ?? 0,
          recentDownloads: j?.crate?.recent_downloads ?? 0,
          version: j?.crate?.newest_version || "",
        };
      } catch {
        return { name, downloads: null };
      }
    })
  );
  return { connector: "crates", crates, updatedAt: new Date().toISOString() };
}

async function fetchUptime(urlsCsv) {
  const urls = urlsCsv.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
  const monitors = await Promise.all(
    urls.map(async (rawUrl) => {
      const start = Date.now();
      try {
        const parsed = new URL(rawUrl);
        const [res, sslDays] = await Promise.all([
          fetch(rawUrl, { method: "HEAD", signal: AbortSignal.timeout(5000) }),
          parsed.protocol === "https:" ? checkTlsExpiryDays(parsed.hostname) : Promise.resolve(null),
        ]);
        return {
          url: rawUrl,
          up: res.ok,
          status: res.status,
          latencyMs: Date.now() - start,
          sslDaysLeft: sslDays,
        };
      } catch {
        return { url: rawUrl, up: false, status: 0, latencyMs: Date.now() - start, sslDaysLeft: null };
      }
    })
  );
  return { connector: "uptime", monitors, updatedAt: new Date().toISOString() };
}

async function fetchSteam() {
  const key = readEnv("STEAM_API_KEY");
  const steamId = readEnv("STEAM_ID");
  if (!key || !steamId) throw new Error("Set STEAM_API_KEY and STEAM_ID in .env");
  const [sum, rec] = await Promise.all([
    fetchJson(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(key)}&steamids=${encodeURIComponent(steamId)}`),
    fetchJson(`https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${encodeURIComponent(key)}&steamid=${encodeURIComponent(steamId)}&count=5`),
  ]);
  const player = sum?.response?.players?.[0] || {};
  return {
    connector: "steam",
    persona: player.personaname || "",
    currentGame: player.gameextrainfo || null,
    recentGames: (rec?.response?.games || []).map((g) => ({
      name: g.name,
      playtime2WeeksMin: g.playtime_2weeks ?? 0,
      playtimeForeverMin: g.playtime_forever ?? 0,
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchChess(chessUser, lichessUser) {
  const out = { connector: "chess", chesscom: null, lichess: null, updatedAt: new Date().toISOString() };
  if (chessUser) {
    try {
      const s = await fetchJson(`https://api.chess.com/pub/player/${encodeURIComponent(chessUser)}/stats`);
      out.chesscom = {
        user: chessUser,
        rapid: s.chess_rapid?.last?.rating ?? null,
        blitz: s.chess_blitz?.last?.rating ?? null,
        bullet: s.chess_bullet?.last?.rating ?? null,
      };
    } catch {}
  }
  if (lichessUser) {
    try {
      const l = await fetchJson(`https://lichess.org/api/user/${encodeURIComponent(lichessUser)}`);
      out.lichess = {
        user: lichessUser,
        rapid: l.perfs?.rapid?.rating ?? null,
        blitz: l.perfs?.blitz?.rating ?? null,
        bullet: l.perfs?.bullet?.rating ?? null,
      };
    } catch {}
  }
  return out;
}

async function fetchMinecraft(host) {
  const json = await fetchJson(`https://api.mcsrvstat.us/3/${encodeURIComponent(host)}`);
  return {
    connector: "minecraft",
    host,
    online: Boolean(json?.online),
    playersOnline: json?.players?.online ?? 0,
    playersMax: json?.players?.max ?? 0,
    version: json?.version || "",
    motd: Array.isArray(json?.motd?.clean) ? json.motd.clean.join(" ").trim() : "",
    updatedAt: new Date().toISOString(),
  };
}

async function fetchSports(league) {
  const safeLeague = safeParam(league || "eng.1", 24) || "eng.1";
  const json = await fetchJson(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${encodeURIComponent(safeLeague)}/scoreboard`
  );
  const matches = (json?.events || []).slice(0, 8).map((ev) => {
    const comp = ev.competitions?.[0];
    return {
      name: ev.shortName || ev.name || "",
      status: ev.status?.type?.shortDetail || "",
      state: ev.status?.type?.state || "",
      teams: (comp?.competitors || []).map((t) => ({
        name: t.team?.shortDisplayName || t.team?.displayName || "",
        score: t.score ?? "0",
        homeAway: t.homeAway || "",
      })),
    };
  });
  return { connector: "sports", league: safeLeague, matches, updatedAt: new Date().toISOString() };
}

async function fetchDuolingo(user) {
  const json = await fetchJson(`https://www.duolingo.com/2017-06-30/users?username=${encodeURIComponent(user)}`);
  const u = json?.users?.[0];
  if (!u) throw new Error("Duolingo user not found");
  return {
    connector: "duolingo",
    user: u.username || user,
    streak: u.streak ?? 0,
    totalXp: u.totalXp ?? 0,
    courses: (u.courses || []).slice(0, 5).map((c) => ({ title: c.title || c.learningLanguage || "", xp: c.xp ?? 0 })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchMonkeytype(user) {
  const headers = {};
  const apeKey = readEnv("MONKEYTYPE_APE_KEY");
  if (apeKey) headers.Authorization = `ApeKey ${apeKey}`;
  const json = await fetchJson(`https://api.monkeytype.com/users/${encodeURIComponent(user)}/profile`, { headers });
  const d = json?.data || {};
  const bestTime = d.personalBests?.time || {};
  const pickBest = (sec) => {
    const top = (bestTime[String(sec)] || [])[0];
    return top ? { wpm: Math.round(top.wpm || 0), acc: Number((top.acc || 0).toFixed(1)) } : null;
  };
  return {
    connector: "monkeytype",
    user: d.name || user,
    completedTests: d.typingStats?.completedTests ?? 0,
    timeTypingSec: Math.round(d.typingStats?.timeTyping ?? 0),
    personalBests: { "15s": pickBest(15), "30s": pickBest(30), "60s": pickBest(60) },
    updatedAt: new Date().toISOString(),
  };
}

async function fetchBluesky(handle) {
  const [prof, feed] = await Promise.all([
    fetchJson(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(handle)}`),
    fetchJson(`https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(handle)}&limit=4`).catch(() => ({ feed: [] })),
  ]);
  return {
    connector: "bluesky",
    handle: prof.handle || handle,
    displayName: prof.displayName || "",
    followers: prof.followersCount ?? 0,
    postsCount: prof.postsCount ?? 0,
    recentPosts: (feed?.feed || []).map((f) => ({
      text: f.post?.record?.text || "",
      createdAt: f.post?.record?.createdAt || "",
    })),
    updatedAt: new Date().toISOString(),
  };
}

async function fetchMastodon(instance, user) {
  const base = instance.startsWith("http") ? instance.replace(/\/+$/, "") : `https://${instance}`;
  const acct = await fetchJson(`${base}/api/v1/accounts/lookup?acct=${encodeURIComponent(user)}`);
  const statuses = await fetchJson(`${base}/api/v1/accounts/${acct.id}/statuses?limit=4&exclude_replies=true`).catch(() => []);
  return {
    connector: "mastodon",
    instance: base,
    user: acct.username || user,
    followers: acct.followers_count ?? 0,
    statusesCount: acct.statuses_count ?? 0,
    recentPosts: (Array.isArray(statuses) ? statuses : []).map((s) => ({
      text: stripHtml(s.content).slice(0, 220),
      url: s.url || "",
      createdAt: s.created_at || "",
    })),
    updatedAt: new Date().toISOString(),
  };
}

function parseIcsBusyFree(icsText) {
  const now = Date.now();
  const blocks = icsText.split("BEGIN:VEVENT").slice(1);
  const parseDt = (raw) => {
    const clean = raw.replace(/[^0-9TZ]/g, "");
    const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?(Z?)/);
    if (!m) return null;
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4] || "00"}:${m[5] || "00"}:${m[6] || "00"}${m[7] || ""}`;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
  };
  let busy = false;
  let busyUntil = null;
  for (const b of blocks) {
    const startLine = b.match(/DTSTART[^:]*:([^\r\n]+)/i)?.[1];
    const endLine = b.match(/DTEND[^:]*:([^\r\n]+)/i)?.[1];
    if (!startLine || !endLine) continue;
    const s = parseDt(startLine);
    const e = parseDt(endLine);
    if (s && e && now >= s && now <= e) {
      busy = true;
      busyUntil = new Date(e).toISOString();
      break;
    }
  }
  return {
    connector: "calendar",
    status: busy ? "busy" : "free",
    busy,
    busyUntil,
    updatedAt: new Date().toISOString(),
  };
}

async function fetchWeather(lat, lon, label) {
  const json = await fetchJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m`
  );
  const c = json?.current || {};
  return {
    connector: "weather",
    location: label || `${lat},${lon}`,
    temperatureC: c.temperature_2m ?? null,
    feelsLikeC: c.apparent_temperature ?? null,
    humidityPct: c.relative_humidity_2m ?? null,
    windKmh: c.wind_speed_10m ?? null,
    weatherCode: c.weather_code ?? null,
    updatedAt: new Date().toISOString(),
  };
}

function getLocalTimePayload(tz, label) {
  const zone = tz || "UTC";
  const now = new Date();
  const time = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long" }).format(now);
  const hourNum = Number(time.split(":")[0] || 12);
  return {
    connector: "localtime",
    timezone: zone,
    location: label || zone,
    time,
    weekday,
    isNight: hourNum >= 20 || hourNum < 6,
    updatedAt: now.toISOString(),
  };
}

async function fetchCrypto(idsCsv) {
  const ids = safeParam(idsCsv || "bitcoin,ethereum,solana", 120).toLowerCase().replace(/\s+/g, "");
  const json = await fetchJson(
    `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`
  );
  const coins = Object.entries(json || {}).map(([id, v]) => ({
    id,
    usd: v?.usd ?? null,
    change24hPct: typeof v?.usd_24h_change === "number" ? Number(v.usd_24h_change.toFixed(2)) : null,
  }));
  return { connector: "crypto", coins, updatedAt: new Date().toISOString() };
}

export async function runConnector(id, searchParams, opts = {}) {
  const spec = CONNECTOR_SPECS.find((s) => s.id === id);
  if (!spec) {
    return { status: 404, body: { error: `Unknown connector '${id}'`, available: CONNECTOR_SPECS.map((c) => c.id) } };
  }
  if (!opts.isAdmin && !isConnectorPublic(id)) {
    return { status: 403, body: { error: `Connector '${id}' is private`, connector: id } };
  }
  const qUser = spec.allowsUserOverride ? safeParam(searchParams.get("user") || "") : "";
  const ttlMs = (spec.ttlSec || DEFAULT_TTL_MS / 1000) * 1000;

  try {
    let data;
    switch (id) {
      case "anilist": {
        const user = qUser || readEnv("ANILIST_USERNAME");
        if (!user) return { status: 400, body: { error: "Set ANILIST_USERNAME or pass ?user=<name>" } };
        data = await cached(`anilist:${user}`, ttlMs, () => fetchAnilist(user));
        break;
      }
      case "mal": {
        const user = qUser || readEnv("MAL_USERNAME");
        if (!user) return { status: 400, body: { error: "Set MAL_USERNAME or pass ?user=<name>" } };
        data = await cached(`mal:${user}`, ttlMs, () => fetchMal(user));
        break;
      }
      case "kitsu": {
        const user = qUser || readEnv("KITSU_USERNAME");
        if (!user) return { status: 400, body: { error: "Set KITSU_USERNAME or pass ?user=<name>" } };
        data = await cached(`kitsu:${user}`, ttlMs, () => fetchKitsu(user));
        break;
      }
      case "letterboxd": {
        const user = qUser || readEnv("LETTERBOXD_USERNAME");
        if (!user) return { status: 400, body: { error: "Set LETTERBOXD_USERNAME or pass ?user=<name>" } };
        data = await cached(`letterboxd:${user}`, ttlMs, () => fetchLetterboxd(user));
        break;
      }
      case "trakt":
        data = await cached("trakt", ttlMs, fetchTrakt);
        break;
      case "goodreads": {
        const url = readEnv("GOODREADS_RSS_URL");
        if (!url) return { status: 400, body: { error: "Set GOODREADS_RSS_URL in .env" } };
        data = await cached("goodreads", ttlMs, async () => ({ connector: "goodreads", items: await fetchRssItems(url), updatedAt: new Date().toISOString() }));
        break;
      }
      case "podcast": {
        const url = readEnv("PODCAST_RSS_URL");
        if (!url) return { status: 400, body: { error: "Set PODCAST_RSS_URL in .env" } };
        data = await cached("podcast", ttlMs, async () => ({ connector: "podcast", episodes: await fetchRssItems(url, 5), updatedAt: new Date().toISOString() }));
        break;
      }
      case "lastfm":
        data = await cached("lastfm", ttlMs, fetchLastfm);
        break;
      case "github": {
        const user = qUser || readEnv("GITHUB_USERNAME");
        if (!user) return { status: 400, body: { error: "Set GITHUB_USERNAME or pass ?user=<name>" } };
        data = await cached(`github:${user}`, ttlMs, () => fetchGithub(user));
        break;
      }
      case "gitlab": {
        const user = qUser || readEnv("GITLAB_USERNAME");
        if (!user) return { status: 400, body: { error: "Set GITLAB_USERNAME or pass ?user=<name>" } };
        data = await cached(`gitlab:${user}`, ttlMs, () => fetchGitlab(user));
        break;
      }
      case "forgejo":
        data = await cached("forgejo", ttlMs, fetchForgejo);
        break;
      case "leetcode": {
        const user = qUser || readEnv("LEETCODE_USERNAME");
        if (!user) return { status: 400, body: { error: "Set LEETCODE_USERNAME or pass ?user=<name>" } };
        data = await cached(`leetcode:${user}`, ttlMs, () => fetchLeetcode(user));
        break;
      }
      case "codeforces": {
        const user = qUser || readEnv("CODEFORCES_HANDLE");
        if (!user) return { status: 400, body: { error: "Set CODEFORCES_HANDLE or pass ?user=<handle>" } };
        data = await cached(`codeforces:${user}`, ttlMs, () => fetchCodeforces(user));
        break;
      }
      case "wakatime": {
        const key = readEnv("WAKATIME_API_KEY");
        if (!key) return { status: 400, body: { error: "Set WAKATIME_API_KEY in .env" } };
        data = await cached("wakatime", ttlMs, () => fetchWakatimeLike("wakatime", "https://wakatime.com", key));
        break;
      }
      case "hackatime": {
        const base = readEnv("HACKATIME_BASE_URL") || "https://hackatime.hackclub.com";
        const key = readEnv("HACKATIME_API_KEY");
        if (!key) return { status: 400, body: { error: "Set HACKATIME_API_KEY in .env" } };
        data = await cached("hackatime", ttlMs, () => fetchWakatimeLike("hackatime", base, key));
        break;
      }
      case "npm": {
        const csv = safeParam(searchParams.get("packages") || readEnv("NPM_PACKAGES"), 160);
        if (!csv) return { status: 400, body: { error: "Set NPM_PACKAGES in .env or pass ?packages=a,b" } };
        data = await cached(`npm:${csv}`, ttlMs, () => fetchNpm(csv));
        break;
      }
      case "pypi": {
        const csv = safeParam(searchParams.get("packages") || readEnv("PYPI_PACKAGES"), 160);
        if (!csv) return { status: 400, body: { error: "Set PYPI_PACKAGES in .env or pass ?packages=a,b" } };
        data = await cached(`pypi:${csv}`, ttlMs, () => fetchPypi(csv));
        break;
      }
      case "crates": {
        const csv = safeParam(searchParams.get("crates") || readEnv("CRATES_LIST"), 160);
        if (!csv) return { status: 400, body: { error: "Set CRATES_LIST in .env or pass ?crates=a,b" } };
        data = await cached(`crates:${csv}`, ttlMs, () => fetchCrates(csv));
        break;
      }
      case "uptime": {
        const csv = readEnv("UPTIME_URLS");
        if (!csv) return { status: 400, body: { error: "Set UPTIME_URLS in .env" } };
        data = await cached("uptime", ttlMs, () => fetchUptime(csv));
        break;
      }
      case "steam":
        data = await cached("steam", ttlMs, fetchSteam);
        break;
      case "chess": {
        const cc = qUser || readEnv("CHESSCOM_USERNAME");
        const li = safeParam(searchParams.get("lichess") || "") || readEnv("LICHESS_USERNAME");
        if (!cc && !li) return { status: 400, body: { error: "Set CHESSCOM_USERNAME / LICHESS_USERNAME or pass ?user=<name>" } };
        data = await cached(`chess:${cc}:${li}`, ttlMs, () => fetchChess(cc, li));
        break;
      }
      case "minecraft": {
        const host = safeParam(searchParams.get("host") || readEnv("MINECRAFT_HOST"), 80);
        if (!host) return { status: 400, body: { error: "Set MINECRAFT_HOST in .env or pass ?host=play.example.com" } };
        data = await cached(`mc:${host}`, ttlMs, () => fetchMinecraft(host));
        break;
      }
      case "sports": {
        const league = safeParam(searchParams.get("league") || readEnv("SPORTS_LEAGUE") || "eng.1", 24);
        data = await cached(`sports:${league}`, ttlMs, () => fetchSports(league));
        break;
      }
      case "duolingo": {
        const user = qUser || readEnv("DUOLINGO_USERNAME");
        if (!user) return { status: 400, body: { error: "Set DUOLINGO_USERNAME or pass ?user=<name>" } };
        data = await cached(`duolingo:${user}`, ttlMs, () => fetchDuolingo(user));
        break;
      }
      case "monkeytype": {
        const user = qUser || readEnv("MONKEYTYPE_USERNAME");
        if (!user) return { status: 400, body: { error: "Set MONKEYTYPE_USERNAME or pass ?user=<name>" } };
        data = await cached(`monkeytype:${user}`, ttlMs, () => fetchMonkeytype(user));
        break;
      }
      case "bluesky": {
        const handle = qUser || readEnv("BLUESKY_HANDLE");
        if (!handle) return { status: 400, body: { error: "Set BLUESKY_HANDLE or pass ?user=<handle>" } };
        data = await cached(`bsky:${handle}`, ttlMs, () => fetchBluesky(handle));
        break;
      }
      case "mastodon": {
        const inst = readEnv("MASTODON_INSTANCE");
        const user = readEnv("MASTODON_USER");
        if (!inst || !user) return { status: 400, body: { error: "Set MASTODON_INSTANCE and MASTODON_USER in .env" } };
        data = await cached(`masto:${inst}:${user}`, ttlMs, () => fetchMastodon(inst, user));
        break;
      }
      case "rss": {
        const url = readEnv("RSS_FEED_URL");
        if (!url) return { status: 400, body: { error: "Set RSS_FEED_URL in .env" } };
        data = await cached("rss", ttlMs, async () => ({ connector: "rss", items: await fetchRssItems(url, 6), updatedAt: new Date().toISOString() }));
        break;
      }
      case "calendar": {
        const url = readEnv("CALENDAR_ICS_URL");
        if (!url) return { status: 400, body: { error: "Set CALENDAR_ICS_URL in .env" } };
        data = await cached("calendar", ttlMs, async () => parseIcsBusyFree(await fetchText(url)));
        break;
      }
      case "weather": {
        const lat = safeParam(searchParams.get("lat") || readEnv("WEATHER_LAT"), 20);
        const lon = safeParam(searchParams.get("lon") || readEnv("WEATHER_LON"), 20);
        const label = safeParam(searchParams.get("label") || readEnv("WEATHER_LABEL"), 40);
        if (!lat || !lon) return { status: 400, body: { error: "Set WEATHER_LAT and WEATHER_LON or pass ?lat=...&lon=..." } };
        data = await cached(`weather:${lat}:${lon}`, ttlMs, () => fetchWeather(lat, lon, label));
        break;
      }
      case "localtime": {
        const tz = safeParam(searchParams.get("tz") || readEnv("TIMEZONE") || "UTC", 40);
        const label = safeParam(searchParams.get("label") || readEnv("WEATHER_LABEL"), 40);
        data = getLocalTimePayload(tz, label);
        break;
      }
      case "crypto": {
        const ids = safeParam(searchParams.get("ids") || readEnv("CRYPTO_IDS") || "bitcoin,ethereum,solana", 120);
        data = await cached(`crypto:${ids}`, ttlMs, () => fetchCrypto(ids));
        break;
      }
      case "roblox": {
        const uid = qUser || readEnv("ROBLOX_USER_ID");
        if (!uid) return { status: 400, body: { error: "Set ROBLOX_USER_ID or pass ?user=<id>" } };
        data = await cached(`roblox:${uid}`, ttlMs, async () => {
          const [u, pres] = await Promise.all([
            fetchJson(`https://users.roblox.com/v1/users/${encodeURIComponent(uid)}`),
            fetchJson("https://presence.roblox.com/v1/presence/users", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ userIds: [Number(uid)] }),
            }).catch(() => ({ userPresences: [] })),
          ]);
          const p = pres?.userPresences?.[0] || {};
          const modes = ["offline", "online", "in-game", "studio", "invisible"];
          return {
            connector: "roblox",
            userId: u.id,
            name: u.name || "",
            displayName: u.displayName || "",
            status: modes[p.userPresenceType] || "offline",
            lastLocation: p.lastLocation || "",
            placeId: p.placeId || null,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "opendota": {
        const aid = qUser || readEnv("OPENDOTA_ACCOUNT_ID");
        if (!aid) return { status: 400, body: { error: "Set OPENDOTA_ACCOUNT_ID or pass ?user=<accountId>" } };
        data = await cached(`opendota:${aid}`, ttlMs, async () => {
          const [prof, wl] = await Promise.all([
            fetchJson(`https://api.opendota.com/api/players/${encodeURIComponent(aid)}`),
            fetchJson(`https://api.opendota.com/api/players/${encodeURIComponent(aid)}/wl`).catch(() => ({ win: 0, lose: 0 })),
          ]);
          return {
            connector: "opendota",
            name: prof?.profile?.personaname || aid,
            rankTier: prof?.rank_tier ?? null,
            wins: wl?.win ?? 0,
            losses: wl?.lose ?? 0,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "speedrun": {
        const user = qUser || readEnv("SPEEDRUN_USERNAME");
        if (!user) return { status: 400, body: { error: "Set SPEEDRUN_USERNAME or pass ?user=<name>" } };
        data = await cached(`speedrun:${user}`, ttlMs, async () => {
          const j = await fetchJson(`https://www.speedrun.com/api/v1/users/${encodeURIComponent(user)}/personal-bests?max=6`);
          return {
            connector: "speedrun",
            user,
            personalBests: (j?.data || []).map((r) => ({
              place: r.place,
              timeSec: r.run?.times?.primary_t ?? null,
              link: r.run?.weblink || "",
            })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "modrinth": {
        const user = qUser || readEnv("MODRINTH_USERNAME");
        if (!user) return { status: 400, body: { error: "Set MODRINTH_USERNAME or pass ?user=<name>" } };
        data = await cached(`modrinth:${user}`, ttlMs, async () => {
          const projects = await fetchJson(`https://api.modrinth.com/v2/user/${encodeURIComponent(user)}/projects`);
          const list = Array.isArray(projects) ? projects : [];
          return {
            connector: "modrinth",
            user,
            projectCount: list.length,
            totalDownloads: list.reduce((sum, p) => sum + (p.downloads || 0), 0),
            projects: list.slice(0, 6).map((p) => ({ title: p.title, downloads: p.downloads || 0, followers: p.followers || 0 })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "retroachievements": {
        const user = readEnv("RA_USERNAME");
        const key = readEnv("RA_API_KEY");
        if (!user || !key) return { status: 400, body: { error: "Set RA_USERNAME and RA_API_KEY in .env" } };
        data = await cached("retroachievements", ttlMs, async () => {
          const j = await fetchJson(`https://retroachievements.org/API/API_GetUserProfile.php?u=${encodeURIComponent(user)}&y=${encodeURIComponent(key)}`);
          return {
            connector: "retroachievements",
            user: j.User || user,
            totalPoints: j.TotalPoints ?? 0,
            totalSoftcorePoints: j.TotalSoftcorePoints ?? 0,
            motto: j.Motto || "",
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "faceit": {
        const nick = readEnv("FACEIT_NICKNAME");
        const key = readEnv("FACEIT_API_KEY");
        if (!nick || !key) return { status: 400, body: { error: "Set FACEIT_NICKNAME and FACEIT_API_KEY in .env" } };
        data = await cached("faceit", ttlMs, async () => {
          const j = await fetchJson(`https://open.faceit.com/data/v4/players?nickname=${encodeURIComponent(nick)}`, {
            headers: { Authorization: `Bearer ${key}` },
          });
          return {
            connector: "faceit",
            nickname: j.nickname || nick,
            cs2Elo: j.games?.cs2?.faceit_elo ?? null,
            cs2Level: j.games?.cs2?.skill_level ?? null,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "youtube": {
        const cid = qUser || readEnv("YOUTUBE_CHANNEL_ID");
        if (!cid) return { status: 400, body: { error: "Set YOUTUBE_CHANNEL_ID or pass ?user=<channelId>" } };
        data = await cached(`youtube:${cid}`, ttlMs, async () => ({
          connector: "youtube",
          channelId: cid,
          videos: await fetchRssItems(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(cid)}`, 5),
          updatedAt: new Date().toISOString(),
        }));
        break;
      }
      case "soundcloud": {
        const url = readEnv("SOUNDCLOUD_RSS_URL");
        if (!url) return { status: 400, body: { error: "Set SOUNDCLOUD_RSS_URL in .env" } };
        data = await cached("soundcloud", ttlMs, async () => ({
          connector: "soundcloud",
          tracks: await fetchRssItems(url, 6),
          updatedAt: new Date().toISOString(),
        }));
        break;
      }
      case "openlibrary": {
        const user = qUser || readEnv("OPENLIBRARY_USERNAME");
        if (!user) return { status: 400, body: { error: "Set OPENLIBRARY_USERNAME or pass ?user=<name>" } };
        data = await cached(`openlibrary:${user}`, ttlMs, async () => {
          const [reading, read] = await Promise.all([
            fetchJson(`https://openlibrary.org/people/${encodeURIComponent(user)}/books/currently-reading.json`).catch(() => ({ reading_log_entries: [] })),
            fetchJson(`https://openlibrary.org/people/${encodeURIComponent(user)}/books/already-read.json`).catch(() => ({ reading_log_entries: [] })),
          ]);
          return {
            connector: "openlibrary",
            user,
            currentlyReading: (reading?.reading_log_entries || []).slice(0, 4).map((e) => e.work?.title || ""),
            readCount: (read?.reading_log_entries || []).length,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "simkl": {
        const cid = readEnv("SIMKL_CLIENT_ID");
        const token = readEnv("SIMKL_USER_TOKEN");
        if (!cid || !token) return { status: 400, body: { error: "Set SIMKL_CLIENT_ID and SIMKL_USER_TOKEN in .env" } };
        data = await cached("simkl", ttlMs, async () => {
          const j = await fetchJson("https://api.simkl.com/users/settings", {
            headers: { Authorization: `Bearer ${token}`, "simkl-api-key": cid },
          });
          return { connector: "simkl", user: j.user?.name || "", updatedAt: new Date().toISOString() };
        });
        break;
      }
      case "bangumi": {
        const user = qUser || readEnv("BANGUMI_USERNAME");
        if (!user) return { status: 400, body: { error: "Set BANGUMI_USERNAME or pass ?user=<name>" } };
        data = await cached(`bangumi:${user}`, ttlMs, async () => {
          const j = await fetchJson(`https://api.bgm.tv/v0/users/${encodeURIComponent(user)}`);
          return {
            connector: "bangumi",
            user: j.username || user,
            nickname: j.nickname || "",
            sign: j.sign || "",
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "stackoverflow": {
        const uid = qUser || readEnv("STACKOVERFLOW_USER_ID");
        if (!uid) return { status: 400, body: { error: "Set STACKOVERFLOW_USER_ID or pass ?user=<id>" } };
        data = await cached(`so:${uid}`, ttlMs, async () => {
          const j = await fetchJson(`https://api.stackexchange.com/2.3/users/${encodeURIComponent(uid)}?site=stackoverflow`);
          const u = j?.items?.[0] || {};
          return {
            connector: "stackoverflow",
            userId: uid,
            displayName: u.display_name || "",
            reputation: u.reputation ?? 0,
            badges: u.badge_counts || {},
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "devto": {
        const user = qUser || readEnv("DEVTO_USERNAME");
        if (!user) return { status: 400, body: { error: "Set DEVTO_USERNAME or pass ?user=<name>" } };
        data = await cached(`devto:${user}`, ttlMs, async () => {
          const list = await fetchJson(`https://dev.to/api/articles?username=${encodeURIComponent(user)}&per_page=5`);
          return {
            connector: "devto",
            user,
            articles: (Array.isArray(list) ? list : []).map((a) => ({
              title: a.title,
              url: a.url,
              reactions: a.positive_reactions_count ?? 0,
              readingTimeMin: a.reading_time_minutes ?? 0,
            })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "hackernews": {
        const user = qUser || readEnv("HACKERNEWS_USERNAME");
        if (!user) return { status: 400, body: { error: "Set HACKERNEWS_USERNAME or pass ?user=<name>" } };
        data = await cached(`hn:${user}`, ttlMs, async () => {
          const u = await fetchJson(`https://hacker-news.firebaseio.com/v0/user/${encodeURIComponent(user)}.json`);
          if (!u) throw new Error("Hacker News user not found");
          return {
            connector: "hackernews",
            user: u.id || user,
            karma: u.karma ?? 0,
            submittedCount: Array.isArray(u.submitted) ? u.submitted.length : 0,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "dockerhub": {
        const ns = qUser || readEnv("DOCKERHUB_NAMESPACE");
        if (!ns) return { status: 400, body: { error: "Set DOCKERHUB_NAMESPACE or pass ?user=<namespace>" } };
        data = await cached(`dockerhub:${ns}`, ttlMs, async () => {
          const j = await fetchJson(`https://hub.docker.com/v2/repositories/${encodeURIComponent(ns)}/?page_size=10`);
          const repos = j?.results || [];
          return {
            connector: "dockerhub",
            namespace: ns,
            totalPulls: repos.reduce((sum, r) => sum + (r.pull_count || 0), 0),
            repos: repos.slice(0, 6).map((r) => ({ name: r.name, pulls: r.pull_count || 0, stars: r.star_count || 0 })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "huggingface": {
        const user = qUser || readEnv("HUGGINGFACE_USERNAME");
        if (!user) return { status: 400, body: { error: "Set HUGGINGFACE_USERNAME or pass ?user=<name>" } };
        data = await cached(`hf:${user}`, ttlMs, async () => {
          const models = await fetchJson(`https://huggingface.co/api/models?author=${encodeURIComponent(user)}&limit=10`);
          const list = Array.isArray(models) ? models : [];
          return {
            connector: "huggingface",
            user,
            modelCount: list.length,
            totalDownloads: list.reduce((sum, m) => sum + (m.downloads || 0), 0),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "codestats": {
        const user = qUser || readEnv("CODESTATS_USERNAME");
        if (!user) return { status: 400, body: { error: "Set CODESTATS_USERNAME or pass ?user=<name>" } };
        data = await cached(`codestats:${user}`, ttlMs, async () => {
          const j = await fetchJson(`https://codestats.net/api/users/${encodeURIComponent(user)}`);
          const langs = Object.entries(j.languages || {})
            .map(([name, v]) => ({ name, xps: v?.xps ?? 0 }))
            .sort((a, b) => b.xps - a.xps)
            .slice(0, 6);
          return {
            connector: "codestats",
            user: j.user || user,
            totalXp: j.total_xp ?? 0,
            newXp: j.new_xp ?? 0,
            topLanguages: langs,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "discord-invite": {
        const code = qUser || readEnv("DISCORD_INVITE_CODE");
        if (!code) return { status: 400, body: { error: "Set DISCORD_INVITE_CODE or pass ?user=<code>" } };
        data = await cached(`dc-inv:${code}`, ttlMs, async () => {
          const j = await fetchJson(`https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=true`);
          return {
            connector: "discord-invite",
            code,
            serverName: j.guild?.name || "",
            members: j.approximate_member_count ?? 0,
            online: j.approximate_presence_count ?? 0,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "reddit": {
        const user = qUser || readEnv("REDDIT_USERNAME");
        if (!user) return { status: 400, body: { error: "Set REDDIT_USERNAME or pass ?user=<name>" } };
        data = await cached(`reddit:${user}`, ttlMs, async () => {
          const [about, posts] = await Promise.all([
            fetchJson(`https://www.reddit.com/user/${encodeURIComponent(user)}/about.json`),
            fetchJson(`https://www.reddit.com/user/${encodeURIComponent(user)}/submitted.json?limit=4`).catch(() => ({ data: { children: [] } })),
          ]);
          return {
            connector: "reddit",
            user: about?.data?.name || user,
            totalKarma: about?.data?.total_karma ?? 0,
            recentPosts: (posts?.data?.children || []).map((c) => ({
              title: c.data?.title || "",
              subreddit: c.data?.subreddit || "",
              score: c.data?.score ?? 0,
            })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "air-quality": {
        const lat = safeParam(searchParams.get("lat") || readEnv("WEATHER_LAT"), 20);
        const lon = safeParam(searchParams.get("lon") || readEnv("WEATHER_LON"), 20);
        if (!lat || !lon) return { status: 400, body: { error: "Set WEATHER_LAT and WEATHER_LON or pass ?lat=...&lon=..." } };
        data = await cached(`aqi:${lat}:${lon}`, ttlMs, async () => {
          const j = await fetchJson(
            `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=us_aqi,pm2_5,pm10,uv_index`
          );
          const c = j?.current || {};
          return {
            connector: "air-quality",
            usAqi: c.us_aqi ?? null,
            pm25: c.pm2_5 ?? null,
            pm10: c.pm10 ?? null,
            uvIndex: c.uv_index ?? null,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "astronomy": {
        const lat = safeParam(searchParams.get("lat") || readEnv("WEATHER_LAT"), 20);
        const lon = safeParam(searchParams.get("lon") || readEnv("WEATHER_LON"), 20);
        if (!lat || !lon) return { status: 400, body: { error: "Set WEATHER_LAT and WEATHER_LON or pass ?lat=...&lon=..." } };
        data = await cached(`astro:${lat}:${lon}`, ttlMs, async () => {
          const j = await fetchJson(
            `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&daily=sunrise,sunset&timezone=auto&forecast_days=1`
          );
          const phases = ["New moon", "Waxing crescent", "First quarter", "Waxing gibbous", "Full moon", "Waning gibbous", "Last quarter", "Waning crescent"];
          const synodic = 29.530588853;
          const refNewMoon = Date.UTC(2000, 0, 6, 18, 14, 0);
          const age = (((Date.now() - refNewMoon) / 86400000) % synodic + synodic) % synodic;
          const phaseIdx = Math.floor((age / synodic) * 8) % 8;
          return {
            connector: "astronomy",
            sunrise: j?.daily?.sunrise?.[0] || null,
            sunset: j?.daily?.sunset?.[0] || null,
            moonPhase: phases[phaseIdx],
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "fx": {
        const base = safeParam(searchParams.get("base") || readEnv("FX_BASE") || "USD", 10).toUpperCase();
        const targets = safeParam(searchParams.get("to") || readEnv("FX_TARGETS") || "EUR,INR,GBP,JPY", 60).toUpperCase();
        data = await cached(`fx:${base}:${targets}`, ttlMs, async () => {
          const j = await fetchJson(`https://api.frankfurter.app/latest?from=${encodeURIComponent(base)}&to=${encodeURIComponent(targets)}`);
          return { connector: "fx", base: j.base || base, rates: j.rates || {}, date: j.date || "", updatedAt: new Date().toISOString() };
        });
        break;
      }
      case "twitch": {
        const user = qUser || readEnv("TWITCH_USERNAME");
        if (!user) return { status: 400, body: { error: "Set TWITCH_USERNAME or pass ?user=<name>" } };
        data = await cached(`twitch:${user}`, ttlMs, async () => {
          const uptime = await fetchText(`https://decapi.me/twitch/uptime/${encodeURIComponent(user)}`).catch(() => "offline");
          const isLive = !/offline|not found|error/i.test(uptime);
          const game = isLive ? await fetchText(`https://decapi.me/twitch/game/${encodeURIComponent(user)}`).catch(() => "") : "";
          const title = isLive ? await fetchText(`https://decapi.me/twitch/title/${encodeURIComponent(user)}`).catch(() => "") : "";
          return { connector: "twitch", user, live: isLive, uptime: isLive ? uptime : null, game: game || null, title: title || null, updatedAt: new Date().toISOString() };
        });
        break;
      }
      case "medium": {
        const user = (qUser || readEnv("MEDIUM_USERNAME")).replace(/^@/, "");
        if (!user) return { status: 400, body: { error: "Set MEDIUM_USERNAME or pass ?user=<name>" } };
        data = await cached(`medium:${user}`, ttlMs, async () => ({
          connector: "medium",
          user,
          articles: await fetchRssItems(`https://medium.com/feed/@${encodeURIComponent(user)}`, 5),
          updatedAt: new Date().toISOString(),
        }));
        break;
      }
      case "substack": {
        const sub = qUser || readEnv("SUBSTACK_SUBDOMAIN");
        if (!sub) return { status: 400, body: { error: "Set SUBSTACK_SUBDOMAIN or pass ?user=<subdomain>" } };
        data = await cached(`substack:${sub}`, ttlMs, async () => ({
          connector: "substack",
          subdomain: sub,
          posts: await fetchRssItems(`https://${encodeURIComponent(sub)}.substack.com/feed`, 5),
          updatedAt: new Date().toISOString(),
        }));
        break;
      }
      case "hashnode": {
        const host = qUser || readEnv("HASHNODE_HOST");
        if (!host) return { status: 400, body: { error: "Set HASHNODE_HOST or pass ?user=<domain>" } };
        data = await cached(`hashnode:${host}`, ttlMs, async () => {
          const query = `query($host: String!) { publication(host: $host) { title posts(first: 5) { edges { node { title brief url publishedAt } } } } }`;
          const j = await fetchJson("https://gql.hashnode.com/", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query, variables: { host } }),
          });
          const pub = j?.data?.publication;
          return {
            connector: "hashnode",
            host,
            title: pub?.title || host,
            posts: (pub?.posts?.edges || []).map((e) => e.node),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "npm-user": {
        const user = qUser || readEnv("NPM_USERNAME");
        if (!user) return { status: 400, body: { error: "Set NPM_USERNAME or pass ?user=<name>" } };
        data = await cached(`npm-user:${user}`, ttlMs, async () => {
          const j = await fetchJson(`https://registry.npmjs.org/-/v1/search?text=maintainer:${encodeURIComponent(user)}&size=10`);
          return {
            connector: "npm-user",
            user,
            total: j.total ?? 0,
            packages: (j.objects || []).map((o) => ({ name: o.package?.name || "", version: o.package?.version || "" })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "github-top": {
        const user = qUser || readEnv("GITHUB_USERNAME");
        if (!user) return { status: 400, body: { error: "Set GITHUB_USERNAME or pass ?user=<name>" } };
        data = await cached(`gh-top:${user}`, ttlMs, async () => {
          const list = await fetchJson(`https://api.github.com/users/${encodeURIComponent(user)}/repos?per_page=50&sort=updated`);
          const sorted = (Array.isArray(list) ? list : [])
            .filter((r) => !r.fork)
            .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0))
            .slice(0, 6)
            .map((r) => ({
              name: r.name,
              stars: r.stargazers_count ?? 0,
              forks: r.forks_count ?? 0,
              language: r.language || "",
              url: r.html_url || "",
            }));
          return { connector: "github-top", user, repos: sorted, updatedAt: new Date().toISOString() };
        });
        break;
      }
      case "http-ping": {
        const pingUrl = readEnv("PING_URL");
        if (!/^https?:\/\//i.test(pingUrl)) return { status: 400, body: { error: "Set PING_URL in .env" } };
        data = await cached(`ping:${pingUrl}`, ttlMs, async () => {
          const t0 = Date.now();
          const res = await fetch(pingUrl, { method: "HEAD", signal: AbortSignal.timeout(5000) });
          return { connector: "http-ping", url: pingUrl, ok: res.ok, status: res.status, latencyMs: Date.now() - t0, updatedAt: new Date().toISOString() };
        });
        break;
      }
      case "lichess-puzzle": {
        const user = qUser || readEnv("LICHESS_USERNAME");
        if (!user) return { status: 400, body: { error: "Set LICHESS_USERNAME or pass ?user=<name>" } };
        data = await cached(`li-puz:${user}`, ttlMs, async () => {
          const u = await fetchJson(`https://lichess.org/api/user/${encodeURIComponent(user)}`);
          return {
            connector: "lichess-puzzle",
            user: u.username || user,
            rating: u.perfs?.puzzle?.rating ?? null,
            games: u.perfs?.puzzle?.games ?? 0,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "wikipedia": {
        const user = qUser || readEnv("WIKIPEDIA_USERNAME");
        if (!user) return { status: 400, body: { error: "Set WIKIPEDIA_USERNAME or pass ?user=<name>" } };
        data = await cached(`wiki:${user}`, ttlMs, async () => {
          const j = await fetchJson(
            `https://en.wikipedia.org/w/api.php?action=query&list=users&ususers=${encodeURIComponent(user)}&usprop=editcount|registration&format=json`
          );
          const u = j?.query?.users?.[0] || {};
          return {
            connector: "wikipedia",
            user: u.name || user,
            editCount: u.editcount ?? 0,
            registeredAt: u.registration || null,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "producthunt": {
        const url = readEnv("PRODUCTHUNT_FEED_URL") || "https://www.producthunt.com/feed";
        data = await cached(`ph:${url}`, ttlMs, async () => ({
          connector: "producthunt",
          launches: await fetchRssItems(url, 6),
          updatedAt: new Date().toISOString(),
        }));
        break;
      }
      case "codepen": {
        const user = qUser || readEnv("CODEPEN_USERNAME");
        if (!user) return { status: 400, body: { error: "Set CODEPEN_USERNAME or pass ?user=<name>" } };
        data = await cached(`codepen:${user}`, ttlMs, async () => ({
          connector: "codepen",
          user,
          pens: await fetchRssItems(`https://codepen.io/${encodeURIComponent(user)}/popular/feed/`, 5),
          updatedAt: new Date().toISOString(),
        }));
        break;
      }
      case "rubygems": {
        const gem = qUser || readEnv("RUBYGEMS_NAME");
        if (!gem) return { status: 400, body: { error: "Set RUBYGEMS_NAME or pass ?user=<gem>" } };
        data = await cached(`gem:${gem}`, ttlMs, async () => {
          const j = await fetchJson(`https://rubygems.org/api/v1/gems/${encodeURIComponent(gem)}.json`);
          return {
            connector: "rubygems",
            name: j.name || gem,
            version: j.version || "",
            downloads: j.downloads ?? 0,
            versionDownloads: j.version_downloads ?? 0,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "packagist": {
        const pkg = qUser || readEnv("PACKAGIST_PACKAGE");
        if (!pkg) return { status: 400, body: { error: "Set PACKAGIST_PACKAGE or pass ?user=vendor/pkg" } };
        data = await cached(`pack:${pkg}`, ttlMs, async () => {
          const j = await fetchJson(`https://packagist.org/packages/${pkg}.json`);
          const p = j?.package || {};
          return {
            connector: "packagist",
            name: p.name || pkg,
            downloads: p.downloads?.total ?? 0,
            monthly: p.downloads?.monthly ?? 0,
            favers: p.favers ?? 0,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "homebrew": {
        const f = qUser || readEnv("HOMEBREW_FORMULA");
        if (!f) return { status: 400, body: { error: "Set HOMEBREW_FORMULA or pass ?user=<formula>" } };
        data = await cached(`brew:${f}`, ttlMs, async () => {
          const j = await fetchJson(`https://formulae.brew.sh/api/formula/${encodeURIComponent(f)}.json`);
          return {
            connector: "homebrew",
            name: j.name || f,
            version: j.versions?.stable || "",
            installs30d: j.analytics?.install?.["30d"]?.[f] ?? null,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "nuget": {
        const pkg = (qUser || readEnv("NUGET_PACKAGE")).toLowerCase();
        if (!pkg) return { status: 400, body: { error: "Set NUGET_PACKAGE or pass ?user=<id>" } };
        data = await cached(`nuget:${pkg}`, ttlMs, async () => {
          const j = await fetchJson(`https://azuresearch-usnc.nuget.org/query?q=packageid:${encodeURIComponent(pkg)}&take=1`);
          const item = j?.data?.[0] || {};
          return {
            connector: "nuget",
            id: item.id || pkg,
            version: item.version || "",
            totalDownloads: item.totalDownloads ?? 0,
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "github-status": {
        data = await cached("gh-status", ttlMs, async () => {
          const j = await fetchJson("https://www.githubstatus.com/api/v2/status.json");
          return {
            connector: "github-status",
            indicator: j.status?.indicator || "unknown",
            description: j.status?.description || "",
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "cloudflare-status": {
        data = await cached("cf-status", ttlMs, async () => {
          const j = await fetchJson("https://www.cloudflarestatus.com/api/v2/status.json");
          return {
            connector: "cloudflare-status",
            indicator: j.status?.indicator || "unknown",
            description: j.status?.description || "",
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "minecraft-bedrock": {
        const host = safeParam(searchParams.get("host") || readEnv("MINECRAFT_BEDROCK_HOST"), 80);
        if (!host) return { status: 400, body: { error: "Set MINECRAFT_BEDROCK_HOST or pass ?host=play.example.com" } };
        data = await cached(`mcb:${host}`, ttlMs, async () => {
          const j = await fetchJson(`https://api.mcsrvstat.us/bedrock/3/${encodeURIComponent(host)}`);
          return {
            connector: "minecraft-bedrock",
            host,
            online: Boolean(j?.online),
            playersOnline: j?.players?.online ?? 0,
            playersMax: j?.players?.max ?? 0,
            version: j?.version || "",
            motd: Array.isArray(j?.motd?.clean) ? j.motd.clean.join(" ").trim() : "",
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "lichess-tv": {
        data = await cached("li-tv", ttlMs, async () => {
          const j = await fetchJson("https://lichess.org/api/tv/channels");
          const channels = Object.entries(j || {}).slice(0, 6).map(([ch, v]) => ({
            channel: ch,
            player: v?.user?.name || "",
            rating: v?.rating ?? null,
            gameId: v?.gameId || "",
          }));
          return { connector: "lichess-tv", channels, updatedAt: new Date().toISOString() };
        });
        break;
      }
      case "lobsters": {
        data = await cached("lobsters", ttlMs, async () => {
          const list = await fetchJson("https://lobste.rs/hottest.json");
          return {
            connector: "lobsters",
            stories: (Array.isArray(list) ? list : []).slice(0, 6).map((s) => ({
              title: s.title,
              url: s.url || s.comments_url,
              score: s.score ?? 0,
              comments: s.comment_count ?? 0,
            })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "nasa-apod": {
        const key = readEnv("NASA_API_KEY") || "DEMO_KEY";
        data = await cached("nasa-apod", ttlMs, async () => {
          const j = await fetchJson(`https://api.nasa.gov/planetary/apod?api_key=${encodeURIComponent(key)}`);
          return {
            connector: "nasa-apod",
            title: j.title || "",
            date: j.date || "",
            url: j.url || "",
            mediaType: j.media_type || "",
            explanation: String(j.explanation || "").slice(0, 240),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "archive-org": {
        const user = qUser || readEnv("ARCHIVE_USERNAME");
        if (!user) return { status: 400, body: { error: "Set ARCHIVE_USERNAME or pass ?user=<creator>" } };
        data = await cached(`archive:${user}`, ttlMs, async () => {
          const j = await fetchJson(
            `https://archive.org/advancedsearch.php?q=creator:${encodeURIComponent(user)}&fl[]=identifier,title,mediatype,publicdate&rows=6&output=json`
          );
          return {
            connector: "archive-org",
            user,
            items: (j?.response?.docs || []).map((d) => ({
              identifier: d.identifier,
              title: d.title,
              type: d.mediatype,
              date: d.publicdate,
            })),
            updatedAt: new Date().toISOString(),
          };
        });
        break;
      }
      case "custom-json": {
        const targetUrl = String(RUNTIME_CFG.customJson?.url || readEnv("CUSTOM_JSON_URL")).trim();
        const dotPath = String(RUNTIME_CFG.customJson?.path || readEnv("CUSTOM_JSON_PATH")).trim();
        const label = String(RUNTIME_CFG.customJson?.label || readEnv("CUSTOM_JSON_LABEL") || "Custom JSON").trim();
        if (!/^https?:\/\//i.test(targetUrl)) {
          return { status: 400, body: { error: "Configure customJson.url via POST /v1/connectors/config or CUSTOM_JSON_URL in .env" } };
        }
        data = await cached(`custom-json:${targetUrl}:${dotPath}`, ttlMs, async () => {
          const json = await fetchJson(targetUrl);
          const value = dotPath
            ? dotPath.split(".").reduce((acc, seg) => (acc != null ? acc[seg] : undefined), json)
            : json;
          return { connector: "custom-json", label, path: dotPath || null, value: value ?? null, updatedAt: new Date().toISOString() };
        });
        break;
      }
      case "custom-rss": {
        const feedUrl = String(RUNTIME_CFG.customRss?.url || readEnv("CUSTOM_RSS_URL")).trim();
        const limit = Math.max(1, Math.min(20, Number(RUNTIME_CFG.customRss?.limit || readEnv("CUSTOM_RSS_LIMIT") || 5)));
        const label = String(RUNTIME_CFG.customRss?.label || readEnv("CUSTOM_RSS_LABEL") || "Custom RSS").trim();
        if (!/^https?:\/\//i.test(feedUrl)) {
          return { status: 400, body: { error: "Configure customRss.url via POST /v1/connectors/config or CUSTOM_RSS_URL in .env" } };
        }
        data = await cached(`custom-rss:${feedUrl}:${limit}`, ttlMs, async () => ({
          connector: "custom-rss",
          label,
          items: await fetchRssItems(feedUrl, limit),
          updatedAt: new Date().toISOString(),
        }));
        break;
      }
      default:
        return { status: 404, body: { error: "Connector not implemented" } };
    }
    return { status: 200, body: data };
  } catch (err) {
    return { status: 502, body: { error: String(err?.message || err || "Connector failed"), connector: id } };
  }
}

export async function bundleConnectors(idsCsv, opts = {}) {
  const ids = String(idsCsv || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 12);
  const out = {};
  const emptyParams = new URLSearchParams();
  await Promise.all(
    ids.map(async (id) => {
      const res = await runConnector(id, emptyParams, opts);
      out[id] = res.status === 200 ? res.body : { error: res.body?.error || "Unavailable", status: res.status };
    })
  );
  return out;
}

function escSvg(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function summarizeConnector(id, data) {
  if (!data || data.error) return { label: id, title: "Unavailable", sub: data?.error || "Not configured" };
  switch (id) {
    case "anilist":
      return {
        label: "AniList",
        title: data.watching?.[0]?.title || `${data.stats?.count ?? 0} anime completed`,
        sub: data.watching?.[0]
          ? `Episode ${data.watching[0].progress}${data.watching[0].episodes ? ` / ${data.watching[0].episodes}` : ""}`
          : `${data.stats?.episodesWatched ?? 0} episodes watched`,
      };
    case "letterboxd":
      return {
        label: "Letterboxd",
        title: data.recent?.[0]?.title || "No films yet",
        sub: data.recent?.[0]?.rating ? `Rated ${data.recent[0].rating} / 5` : (data.recent?.[0]?.watchedDate || ""),
      };
    case "duolingo":
      return { label: "Duolingo", title: `${data.streak ?? 0}-day streak`, sub: `${data.totalXp ?? 0} total XP` };
    case "monkeytype":
      return {
        label: "Monkeytype",
        title: `${data.personalBests?.["60s"]?.wpm ?? data.personalBests?.["30s"]?.wpm ?? 0} WPM`,
        sub: `${data.completedTests ?? 0} tests completed`,
      };
    case "chess":
      return {
        label: "Chess",
        title: `Rapid ${data.chesscom?.rapid ?? data.lichess?.rapid ?? "-"}`,
        sub: `Blitz ${data.chesscom?.blitz ?? data.lichess?.blitz ?? "-"}`,
      };
    case "leetcode":
      return {
        label: "LeetCode",
        title: `${data.solved?.all ?? 0} solved`,
        sub: `E ${data.solved?.easy ?? 0} · M ${data.solved?.medium ?? 0} · H ${data.solved?.hard ?? 0}`,
      };
    case "codeforces":
      return { label: "Codeforces", title: `${data.rating ?? "-"} (${data.rank || "unrated"})`, sub: `Max ${data.maxRating ?? "-"}` };
    case "github":
      return { label: "GitHub", title: `${data.publicRepos ?? 0} repos`, sub: `${data.followers ?? 0} followers` };
    case "steam":
      return { label: "Steam", title: data.currentGame || data.recentGames?.[0]?.name || "Idle", sub: data.persona || "" };
    case "wakatime":
    case "hackatime":
      return { label: id === "wakatime" ? "WakaTime" : "Hackatime", title: data.totalText || "0 hrs", sub: data.languages?.[0]?.name || "Last 7 days" };
    case "uptime": {
      const total = data.monitors?.length || 0;
      const up = (data.monitors || []).filter((m) => m.up).length;
      return { label: "Uptime", title: `${up} / ${total} online`, sub: data.stale ? "Cached snapshot" : "Live check" };
    }
    case "weather":
      return { label: data.location || "Weather", title: `${data.temperatureC ?? "-"}°C`, sub: `Humidity ${data.humidityPct ?? "-"}% · Wind ${data.windKmh ?? "-"} km/h` };
    case "localtime":
      return { label: data.location || "Local time", title: data.time || "", sub: data.weekday || "" };
    case "minecraft":
      return { label: "Minecraft", title: data.online ? `${data.playersOnline}/${data.playersMax} online` : "Offline", sub: data.host || "" };
    case "custom-json":
      return { label: data.label || "Custom JSON", title: String(data.value ?? "-").slice(0, 38), sub: data.path || "" };
    default:
      return { label: id, title: data.user || data.label || "Connected", sub: data.stale ? "Stale cache" : "Live data" };
  }
}

export function renderConnectorSvg(id, data) {
  const s = summarizeConnector(id, data);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="88" viewBox="0 0 380 88" role="img" aria-label="${escSvg(s.label)}: ${escSvg(s.title)}">
  <rect width="380" height="88" rx="6" fill="#111111" stroke="#27272a" />
  <rect x="16" y="18" width="6" height="6" fill="#f4f4f5" />
  <text x="29" y="25" fill="#a1a1aa" font-family="ui-monospace, Menlo, monospace" font-size="11">${escSvg(s.label)}</text>
  <text x="16" y="50" fill="#f4f4f5" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="600">${escSvg(String(s.title).slice(0, 36))}</text>
  <text x="16" y="70" fill="#a1a1aa" font-family="ui-monospace, Menlo, monospace" font-size="11">${escSvg(String(s.sub).slice(0, 52))}</text>
</svg>`;
}
