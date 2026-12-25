// Optional third-party presence connectors for Carbon Presence Hub.
// Every connector is opt-in via .env (or safe public query overrides),
// cached in memory, and isolated so upstream failures never impact /v1/state.

import tls from "node:tls";

const CACHE = new Map();
const DEFAULT_TTL_MS = 5 * 60 * 1000;

function readEnv(key) {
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

async function cached(key, ttlMs, loader) {
  const now = Date.now();
  const hit = CACHE.get(key);
  if (hit && hit.expiresAt > now) {
    return { ...hit.data, cached: true };
  }
  const data = await loader();
  CACHE.set(key, { data, expiresAt: now + ttlMs });
  return { ...data, cached: false };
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
];

export function listConnectors() {
  return CONNECTOR_SPECS.map((spec) => {
    const configured =
      spec.id === "localtime" ||
      spec.env.some((k) => Boolean(readEnv(k)));
    return {
      id: spec.id,
      category: spec.category,
      name: spec.name,
      description: spec.description,
      endpoint: `/v1/connectors/${spec.id}`,
      env: spec.env,
      configured,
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

export async function runConnector(id, searchParams) {
  const spec = CONNECTOR_SPECS.find((s) => s.id === id);
  if (!spec) {
    return { status: 404, body: { error: `Unknown connector '${id}'`, available: CONNECTOR_SPECS.map((c) => c.id) } };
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
      default:
        return { status: 404, body: { error: "Connector not implemented" } };
    }
    return { status: 200, body: data };
  } catch (err) {
    return { status: 502, body: { error: String(err?.message || err || "Connector failed"), connector: id } };
  }
}
