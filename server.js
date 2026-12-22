/* Cinehound — multi-provider movie & TV stream finder.
 * Zero frameworks: Node http server + one worker thread per provider. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { Worker } = require("worker_threads");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "ui");
const PROVIDERS_DIR = path.join(ROOT, "providers");
const PORT = Number(process.env.PORT || 4173);

/* ── env / config ───────────────────────────────────────────── */
(function loadEnv() {
  const envFile = path.join(ROOT, ".env");
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
})();

function defaultTmdbKey() {
  if (process.env.TMDB_API_KEY) return process.env.TMDB_API_KEY.trim();
  // Providers ship with a working public TMDB key — reuse it as the default.
  try {
    for (const f of fs.readdirSync(PROVIDERS_DIR)) {
      if (!f.endsWith(".js")) continue;
      const m = fs.readFileSync(path.join(PROVIDERS_DIR, f), "utf8").match(/TMDB_API_KEY\s*=\s*["']([0-9a-f]{32})["']/i);
      if (m) return m[1];
    }
  } catch {}
  // Newer (minified) providers hide the key, so keep a working public key as the last resort.
  return "1865f43a0549ca50d341dd9ab8b29f49";
}
const TMDB_KEY = defaultTmdbKey();
const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_IMG = "https://image.tmdb.org/t/p";

/* ── content types ──────────────────────────────────────────── */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/* ── tiny helpers ───────────────────────────────────────────── */
const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  });
  res.end(body);
};

const send = (res, code, text, type = "text/plain; charset=utf-8") => {
  res.writeHead(code, { "Content-Type": type, "Access-Control-Allow-Origin": "*" });
  res.end(text);
};

/* ── provider registry ──────────────────────────────────────── */
const PROVIDERS = (() => {
  let manifest = {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "providers-manifest.json"), "utf8"));
    for (const p of raw.providers || []) manifest[p.id] = p;
  } catch {}

  return fs
    .readdirSync(PROVIDERS_DIR)
    .filter((f) => f.endsWith(".js"))
    .map((f) => {
      const id = f.replace(/\.js$/, "");
      const meta = manifest[id] || {};
      const label = meta.name || id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      return {
        id,
        name: label,
        file: f,
        description: meta.description || "",
        types: Array.isArray(meta.supportedTypes) && meta.supportedTypes.length ? meta.supportedTypes : ["movie", "tv"],
        formats: meta.formats || [],
        category: meta.category || "general",
        language: meta.contentLanguage || ["en"],
        maxResolution: meta.maxResolution || "",
        logo: meta.logo || "",
        manifestEnabled: meta.enabled !== false,
      };
    });
})();
const PROVIDER_MAP = new Map(PROVIDERS.map((p) => [p.id, p]));

/* ── run one provider in its own thread ─────────────────────── */
const MAX_TIMEOUT = Number(process.env.PROVIDER_TIMEOUT_MS || 28000);
const CONCURRENCY = Number(process.env.PROVIDER_CONCURRENCY || 8);
const WORKER_HEAP_MB = Number(process.env.WORKER_HEAP_MB || 384);

function runProviderInline(prov, args, timeout = MAX_TIMEOUT) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let done = false;
    const finish = (payload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ id: prov.id, name: prov.name, ms: Date.now() - t0, ...payload });
    };
    const timer = setTimeout(
      () => finish({ streams: [], error: `timed out after ${Math.round(timeout / 1000)}s` }),
      timeout
    );
    try {
      const file = path.join(PROVIDERS_DIR, prov.file);
      let mod;
      try {
        mod = require(file);
      } catch (err) {
        if (err && err.code === "MODULE_NOT_FOUND") {
          // Some providers were loaded earlier without an export snapshot; retry fresh.
          delete require.cache[require.resolve(file)];
          mod = require(file);
        } else throw err;
      }
      const fn = (mod && (mod.getStreams || (mod.default && mod.default.getStreams))) || globalThis.getStreams;
      if (typeof fn !== "function") {
        finish({ streams: [], error: "provider does not export getStreams" });
        return;
      }
      Promise.resolve(fn(...args))
        .then((res) => finish({ streams: Array.isArray(res) ? res : [] }))
        .catch((err) => finish({ streams: [], error: String((err && err.message) || err || "unknown error").slice(0, 300) }));
    } catch (err) {
      finish({ streams: [], error: String((err && err.message) || err || "unknown error").slice(0, 300) });
    }
  });
}

function runProvider(prov, args, timeout = MAX_TIMEOUT) {
  // Serverless (Vercel) has no stable worker_threads path — run inline there.
  if (process.env.CINEHOUND_INLINE === "1" || process.env.VERCEL) return runProviderInline(prov, args, timeout);
  return new Promise((resolve) => {
    const t0 = Date.now();
    let worker;
    try {
      worker = new Worker(path.join(ROOT, "worker.js"), {
        workerData: { file: path.join(PROVIDERS_DIR, prov.file), args },
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
      });
      // Swallow provider console noise so it doesn't flood the server log.
      worker.stdout.resume();
      worker.stderr.resume();
    } catch (err) {
      resolve({ id: prov.id, name: prov.name, ms: 0, streams: [], error: `spawn failed: ${err.message}` });
      return;
    }

    let done = false;
    const finish = (payload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      resolve({ id: prov.id, name: prov.name, ms: Date.now() - t0, ...payload });
    };
    const timer = setTimeout(
      () => finish({ streams: [], error: `timed out after ${Math.round(timeout / 1000)}s` }),
      timeout
    );
    worker.once("message", (msg) => {
      if (msg && msg.ok) finish({ streams: Array.isArray(msg.streams) ? msg.streams : [] });
      else finish({ streams: [], error: (msg && msg.error) || "provider failed" });
    });
    worker.once("error", (err) => finish({ streams: [], error: String((err && err.message) || err).slice(0, 300) }));
    worker.once("exit", (code) => {
      if (!done && code !== 0) finish({ streams: [], error: `worker exited (${code})` });
      else if (!done) finish({ streams: [], error: "provider returned nothing" });
    });
  });
}

async function runPool(tasks, limit) {
  const out = new Array(tasks.length);
  let next = 0;
  async function pump() {
    while (next < tasks.length) {
      const i = next++;
      out[i] = await tasks[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, pump));
  return out;
}

/* ── stream normalization ───────────────────────────────────── */
function guessQuality(text) {
  const t = String(text || "");
  if (/\b(2160p|4k|uhd)\b/i.test(t)) return "4K";
  if (/\b(1080p|fhd)\b/i.test(t)) return "1080p";
  if (/\b(720p|hd)\b/i.test(t)) return "720p";
  if (/\b(480p|sd)\b/i.test(t)) return "480p";
  if (/\b(360p)\b/i.test(t)) return "360p";
  if (/\bcam\b/i.test(t)) return "CAM";
  return "";
}

function streamKind(url, mime) {
  const m = String(mime || "").toLowerCase();
  if (/mpegurl|x-mpegurl/.test(m)) return "m3u8";
  if (/dash\+xml/.test(m)) return "dash";
  if (/matroska/.test(m)) return "mkv";
  if (/webm/.test(m)) return "webm";
  if (/mp4|quicktime/.test(m)) return "mp4";
  if (/mp2t/.test(m)) return "m3u8";
  if (/\.m3u8(\?|#|$)/i.test(url)) return "m3u8";
  if (/\.mp4(\?|#|$)/i.test(url)) return "mp4";
  if (/\.mkv(\?|#|$)/i.test(url)) return "mkv";
  if (/\.webm(\?|#|$)/i.test(url)) return "webm";
  if (/\.(mpd)(\?|#|$)/i.test(url)) return "dash";
  return "page";
}

function cleanHeaders(h) {
  const out = {};
  if (!h || typeof h !== "object") return out;
  for (const [k, v] of Object.entries(h)) {
    if (!k || v == null) continue;
    const key = String(k).trim().toLowerCase();
    if (["host", "content-length", "connection", "accept-encoding"].includes(key)) continue;
    out[key] = String(v);
  }
  return out;
}

function streamHeaders(s) {
  const merged = {
    ...(s.headers && typeof s.headers === "object" ? s.headers : {}),
    ...(s.behaviorHints && s.behaviorHints.proxyHeaders && typeof s.behaviorHints.proxyHeaders === "object"
      ? s.behaviorHints.proxyHeaders.request || s.behaviorHints.proxyHeaders
      : {}),
  };
  return cleanHeaders(merged);
}

function prettySize(s, text) {
  const mb = Number(s.sizeInMB);
  if (Number.isFinite(mb) && mb > 0) return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
  const m = String(text || "").match(/\b([\d.]+)\s*(GB|MB)\b/i);
  return m ? `${m[1]} ${m[2].toUpperCase()}` : typeof s.size === "string" && /^[\d.]+\s*[GMK]B$/i.test(s.size) ? s.size : "";
}

function normalizeStream(raw, prov) {
  let s = raw;
  if (typeof raw === "string") s = { url: raw };
  if (!s || typeof s !== "object") return null;
  const url = s.url || s.externalUrl || s.link || s.file || s.src || "";
  if (!url || !/^https?:\/\//i.test(url)) return null;

  // Nuvio providers pack details into multiline name/title fields.
  const lines = (v) => String(v || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const nameText = lines(s.name).join(" · ");
  const titleLines = lines(s.title);
  const text = [nameText, ...titleLines].join(" · ");
  const title = (titleLines[0] || nameText || "Stream").replace(/\s+/g, " ").trim();
  const quality = String(s.quality || guessQuality(text) || "").trim();
  const size = prettySize(s, text);

  return {
    provider: prov.id,
    providerName: prov.name,
    title,
    subtitle: nameText && nameText !== title ? nameText : "",
    quality,
    url,
    kind: streamKind(url, s.type),
    size,
    subtitles: Array.isArray(s.subtitles) ? s.subtitles.filter((x) => x && x.url) : [],
    headers: streamHeaders(s),
  };
}

const Q_RANK = { "4K": 5, "2160p": 5, "1080p": 4, "720p": 3, "480p": 2, "360p": 1, CAM: 0 };

/* ── TMDB ───────────────────────────────────────────────────── */
const tmdbCache = new Map();
async function tmdb(pathname, params = {}) {
  if (!TMDB_KEY) throw Object.assign(new Error("TMDB key missing: set TMDB_API_KEY in .env"), { status: 503 });
  const qs = new URLSearchParams({ api_key: TMDB_KEY, ...params });
  const url = `${TMDB_BASE}${pathname}?${qs}`;
  if (tmdbCache.has(url)) return tmdbCache.get(url);
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw Object.assign(new Error(`TMDB ${r.status}`), { status: r.status });
  const data = await r.json();
  if (tmdbCache.size > 200) tmdbCache.clear();
  tmdbCache.set(url, data);
  return data;
}

const img = (p, size = "w500") => (p ? `${TMDB_IMG}/${size}${p}` : "");

function mapListItem(m) {
  const type = m.media_type === "tv" || m.first_air_date || (!m.title && m.name) ? "tv" : "movie";
  return {
    tmdbId: m.id,
    type: m.media_type === "person" ? "person" : type,
    title: m.title || m.name || m.original_title || m.original_name || "Untitled",
    year: String(m.release_date || m.first_air_date || "").slice(0, 4),
    poster: img(m.poster_path),
    backdrop: img(m.backdrop_path, "w1280"),
    rating: m.vote_average ? Number(m.vote_average.toFixed(1)) : null,
    overview: m.overview || "",
    popularity: m.popularity || 0,
  };
}

function mapDetail(d, type) {
  const isTv = type === "tv";
  return {
    tmdbId: d.id,
    type,
    title: d.title || d.name || d.original_title || d.original_name,
    originalTitle: d.original_title || d.original_name || "",
    year: String(d.release_date || d.first_air_date || "").slice(0, 4),
    poster: img(d.poster_path),
    backdrop: img(d.backdrop_path, "w1280"),
    rating: d.vote_average ? Number(d.vote_average.toFixed(1)) : null,
    votes: d.vote_count || 0,
    runtime: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || 0,
    genres: (d.genres || []).map((g) => g.name),
    overview: d.overview || "",
    isTv,
    seasons: isTv
      ? (d.seasons || [])
          .filter((s) => s.season_number > 0 || (s.season_number === 0 && s.episode_count > 0))
          .map((s) => ({ season: s.season_number, episodes: s.episode_count || 0, name: s.name || `Season ${s.season_number}`, airDate: s.air_date || "" }))
      : [],
    imdbId: (d.external_ids && d.external_ids.imdb_id) || "",
    status: d.status || "",
    tagline: d.tagline || "",
  };
}

/* ── stream aggregation ─────────────────────────────────────── */
async function collectStreams({ tmdbId, type, season, episode, providerIds }) {
  const wanted = (providerIds && providerIds.length ? providerIds : PROVIDERS.map((p) => p.id))
    .map((id) => PROVIDER_MAP.get(id))
    .filter(Boolean)
    .filter((p) => p.types.includes(type));

  const s = type === "tv" ? Math.max(1, Number(season) || 1) : null;
  const e = type === "tv" ? Math.max(1, Number(episode) || 1) : null;

  const t0 = Date.now();
  const tasks = wanted.map((prov) => () => runProvider(prov, [String(tmdbId), type, s, e]));
  const results = await runPool(tasks, CONCURRENCY);

  const streams = [];
  const seen = new Set();
  const resultsByProvider = results.map((r) => {
    const prov = PROVIDER_MAP.get(r.id);
    const list = [];
    for (const raw of r.streams) {
      const st = normalizeStream(raw, prov);
      if (!st) continue;
      const key = `${st.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(st);
      streams.push(st);
    }
    list.sort((a, b) => (Q_RANK[b.quality] || 0) - (Q_RANK[a.quality] || 0));
    return { id: r.id, name: r.name, ms: r.ms, error: r.error || "", count: list.length, streams: list };
  });

  resultsByProvider.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    tmdbId: Number(tmdbId),
    type,
    season: s,
    episode: e,
    ms: Date.now() - t0,
    total: streams.length,
    providersQueried: wanted.length,
    streams,
    results: resultsByProvider,
  };
}

/* ── media proxy (direct streams + m3u8 rewrite) ────────────── */
function encodeHeaders(h) {
  return Buffer.from(JSON.stringify(h || {}), "utf8").toString("base64url");
}
function decodeHeaders(v) {
  if (!v) return {};
  try {
    return cleanHeaders(JSON.parse(Buffer.from(String(v), "base64url").toString("utf8")));
  } catch {
    return {};
  }
}
const proxyUrl = (target, headers) =>
  `/api/proxy?u=${encodeURIComponent(target)}${Object.keys(headers).length ? `&h=${encodeHeaders(headers)}` : ""}`;

const FORWARD_REQ = ["range", "if-range", "user-agent", "accept"];

/* Browsers download anything they can't type — never hand them octet-stream
 * for a media file, and always mark it inline. */
function mediaType(ctype, url) {
  const ct = String(ctype || "").toLowerCase();
  const clean = ct.split(";")[0].trim();
  if (clean && clean !== "application/octet-stream" && clean !== "binary/octet-stream" && clean !== "text/plain") {
    return ctype;
  }
  const path = String(url || "").split("?")[0].toLowerCase();
  if (path.endsWith(".mp4") || path.endsWith(".m4v")) return "video/mp4";
  if (path.endsWith(".mkv")) return "video/x-matroska";
  if (path.endsWith(".webm")) return "video/webm";
  if (path.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (path.endsWith(".mpd")) return "application/dash+xml";
  if (path.endsWith(".ts")) return "video/mp2t";
  if (path.endsWith(".mp3")) return "audio/mpeg";
  if (path.endsWith(".m4a") || path.endsWith(".aac")) return "audio/mp4";
  if (path.endsWith(".vtt")) return "text/vtt";
  if (path.endsWith(".srt")) return "text/plain; charset=utf-8";
  return ctype || "application/octet-stream";
}

async function handleProxy(req, res, url) {
  const target = url.searchParams.get("u");
  if (!target || !/^https?:\/\//i.test(target)) return send(res, 400, "bad url");
  const extra = decodeHeaders(url.searchParams.get("h"));
  const headers = { ...extra };
  for (const k of FORWARD_REQ) {
    const v = req.headers[k];
    if (v) headers[k] = k === "accept" ? "*/*" : v;
  }
  if (!headers["user-agent"]) {
    headers["user-agent"] =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
  }
  if (!headers["accept"]) headers["accept"] = "*/*";

  let upstream;
  try {
    upstream = await fetch(target, { headers, redirect: "follow" });
  } catch (err) {
    return send(res, 502, `upstream fetch failed: ${err.message}`);
  }
  if (!upstream.ok && upstream.status !== 206) {
    return send(res, upstream.status === 404 ? 404 : 502, `upstream ${upstream.status}`);
  }

  const ctype = upstream.headers.get("content-type") || "application/octet-stream";
  const finalUrl = upstream.url || target;
  const isM3u8 = /mpegurl/i.test(ctype) || /\.m3u8(\?|$)/i.test(finalUrl) || /\.m3u8(\?|$)/i.test(target);
  const isMpd = /dash\+xml/i.test(ctype) || /\.mpd(\?|$)/i.test(finalUrl);

  if (isM3u8) {
    const text = await upstream.text();
    const out = rewriteM3u8(text, finalUrl, extra);
    res.writeHead(200, {
      "Content-Type": "application/vnd.apple.mpegurl",
      "Content-Disposition": "inline",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    });
    return res.end(out);
  }
  if (isMpd) {
    const text = await upstream.text();
    const out = text.replace(/(https?:\/\/[^"'<>]+)/g, (m) => proxyUrl(m, extra));
    res.writeHead(200, { "Content-Type": "application/dash+xml", "Access-Control-Allow-Origin": "*" });
    return res.end(out);
  }

  const outHeaders = {
    "Content-Type": mediaType(ctype, finalUrl),
    "Content-Disposition": "inline",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=3600",
  };
  for (const h of ["content-length", "content-range", "accept-ranges"]) {
    const v = upstream.headers.get(h);
    if (v) outHeaders[h] = v;
  }
  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body) return res.end();
  const { Readable } = require("stream");
  const nodeStream = Readable.fromWeb(upstream.body);
  nodeStream.on("error", () => res.destroy());
  nodeStream.pipe(res);
  req.on("close", () => nodeStream.destroy());
}

function rewriteM3u8(text, baseUrl, headers) {
  const abs = (u) => {
    try {
      return new URL(u, baseUrl).toString();
    } catch {
      return u;
    }
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const raw = line.trim();
      if (!raw) return line;
      if (raw.startsWith("#")) {
        // Rewrite URI="..." inside EXT-X-KEY / EXT-X-MAP / EXT-X-MEDIA / EXT-X-I-FRAME-STREAM-INF
        return line.replace(/URI="([^"]+)"/g, (m, u) => `URI="${proxyUrl(abs(u), headers)}"`);
      }
      return proxyUrl(abs(raw), headers);
    })
    .join("\n");
}

/* ── API router ─────────────────────────────────────────────── */
async function handleApi(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      return res.end();
    }

    if (p === "/api/health") {
      return json(res, 200, { ok: true, name: "cinehound", providers: PROVIDERS.length, tmdb: Boolean(TMDB_KEY), uptime: process.uptime() });
    }

    if (p === "/api/providers") {
      return json(res, 200, {
        count: PROVIDERS.length,
        providers: PROVIDERS.map((x) => ({
          id: x.id,
          name: x.name,
          description: x.description,
          types: x.types,
          formats: x.formats,
          category: x.category,
          language: x.language,
          maxResolution: x.maxResolution,
          logo: x.logo,
        })),
      });
    }

    if (p === "/api/trending") {
      const data = await tmdb("/trending/all/week");
      const items = (data.results || []).filter((m) => m.media_type !== "person").map(mapListItem);
      return json(res, 200, { items });
    }

    if (p === "/api/search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return json(res, 200, { items: [], query: "" });
      const data = await tmdb("/search/multi", { query: q, include_adult: "false", page: "1" });
      const items = (data.results || []).filter((m) => m.media_type !== "person").map(mapListItem);
      return json(res, 200, { query: q, items });
    }

    if (p.startsWith("/api/title/")) {
      const parts = p.split("/").filter(Boolean); // api, title, type, id
      const type = parts[2] === "tv" ? "tv" : "movie";
      const id = parts[3];
      if (!/^\d+$/.test(String(id || ""))) return json(res, 400, { error: "bad id" });
      const data = await tmdb(`/${type}/${id}`, { append_to_response: "external_ids" });
      return json(res, 200, { title: mapDetail(data, type) });
    }

    if (p === "/api/stream") {
      // Single-provider lookup so the browser can render groups as they land.
      const tmdbId = (url.searchParams.get("tmdb") || "").trim();
      const type = url.searchParams.get("type") === "tv" ? "tv" : "movie";
      const prov = PROVIDER_MAP.get(url.searchParams.get("provider") || "");
      if (!/^\d+$/.test(tmdbId)) return json(res, 400, { error: "tmdb id required" });
      if (!prov) return json(res, 404, { error: "unknown provider" });
      if (!prov.types.includes(type)) return json(res, 200, { id: prov.id, name: prov.name, ms: 0, streams: [], error: "", skipped: true, count: 0 });
      const season = type === "tv" ? Math.max(1, Number(url.searchParams.get("s")) || 1) : null;
      const episode = type === "tv" ? Math.max(1, Number(url.searchParams.get("e")) || 1) : null;
      const r = await runProvider(prov, [tmdbId, type, season, episode]);
      const streams = [];
      for (const raw of r.streams || []) {
        const st = normalizeStream(raw, prov);
        if (st) streams.push(st);
      }
      streams.sort((a, b) => (Q_RANK[b.quality] || 0) - (Q_RANK[a.quality] || 0));
      return json(res, 200, { id: prov.id, name: prov.name, ms: r.ms, error: r.error || "", count: streams.length, streams });
    }

    if (p === "/api/season") {
      const id = (url.searchParams.get("tmdb") || "").trim();
      const s = Math.max(0, Number(url.searchParams.get("s")) || 1);
      if (!/^\d+$/.test(id)) return json(res, 400, { error: "tmdb id required" });
      const data = await tmdb(`/tv/${id}/season/${s}`);
      return json(res, 200, {
        season: s,
        episodes: (data.episodes || []).map((ep) => ({
          episode: ep.episode_number,
          name: ep.name || `Episode ${ep.episode_number}`,
          overview: ep.overview || "",
          still: img(ep.still_path, "w500"),
          airDate: ep.air_date || "",
          runtime: ep.runtime || 0,
          rating: ep.vote_average ? Number(ep.vote_average.toFixed(1)) : null,
        })),
      });
    }

    if (p === "/api/streams") {
      const tmdbId = (url.searchParams.get("tmdb") || "").trim();
      const type = url.searchParams.get("type") === "tv" ? "tv" : "movie";
      if (!/^\d+$/.test(tmdbId)) return json(res, 400, { error: "tmdb id required" });
      const season = url.searchParams.get("s");
      const episode = url.searchParams.get("e");
      const providerIds = (url.searchParams.get("providers") || "").split(",").map((s) => s.trim()).filter(Boolean);
      const data = await collectStreams({ tmdbId, type, season, episode, providerIds });
      return json(res, 200, data);
    }

    return json(res, 404, { error: "unknown api route" });
  } catch (err) {
    return json(res, err.status && Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500, {
      error: String((err && err.message) || err),
    });
  }
}

/* ── static files ───────────────────────────────────────────── */
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, "forbidden");
  fs.readFile(file, (err, buf) => {
    if (err) {
      // SPA fallback for extension-less routes
      if (!path.extname(rel)) {
        return fs.readFile(path.join(PUBLIC_DIR, "index.html"), (e2, html) =>
          e2 ? send(res, 404, "not found") : send(res, 200, html, MIME[".html"])
        );
      }
      return send(res, 404, "not found");
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(buf);
  });
}

/* ── server ─────────────────────────────────────────────────── */
function handle(req, res) {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    return send(res, 400, "bad request");
  }
  if (url.pathname === "/api/proxy") return handleProxy(req, res, url);
  if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
  return serveStatic(req, res, url);
}
const server = http.createServer(handle);

if (require.main === module) {
  server.listen(PORT, () => {
    console.log("");
    console.log("  CINEHOUND");
    console.log(`  local:     http://localhost:${PORT}`);
    console.log(`  providers: ${PROVIDERS.length} loaded from ./providers`);
    console.log(`  tmdb key:  ${TMDB_KEY ? "ready" : "MISSING (set TMDB_API_KEY in .env)"}`);
    console.log("");
  });
}

/* Default export is the request handler so Vercel's root server.js zero-config works;
 * named properties keep the local server + tests working. */
module.exports = handle;
module.exports.handle = handle;
module.exports.server = server;
module.exports.PROVIDERS = PROVIDERS;
module.exports.collectStreams = collectStreams;
module.exports.normalizeStream = normalizeStream;
