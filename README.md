# Cinehound

Search any movie or series once, then pull streams from **66 providers** in parallel - each in its own sandboxed worker thread, with a built-in media proxy so direct MP4/MKV and HLS (`.m3u8`) links actually play in the browser.

> Separate project from Bandit. Lives in `C:\Users\hasna\Desktop\cinehound`.
> **GitHub:** https://github.com/togiiibolt-spec/cinehound
> **Live API + UI (Vercel):** https://cinehound-puce.vercel.app
> **Pages UI:** https://togiiibolt-spec.github.io/cinehound/

GitHub Pages hosts the static `ui/` only (no Node runtime). To connect the Pages UI to a live API server, set `window.CINEHOUND_API_BASE` in `ui/config.js` (for example `https://your-cinehound-host.example`) and publish that value in the `gh-pages` branch's `config.js`. Leave it blank when serving `server.js` at the same origin. The deployed Pages config points at `https://cinehound-puce.vercel.app`.

## Quick start

```powershell
cd C:\Users\hasna\Desktop\cinehound
npm install
npm start
# open http://localhost:4173
```

Requirements: Node 18+ (tested on Node 24).

TMDB key: uses `TMDB_API_KEY` from `.env` if present, otherwise auto-reuses the key shipped inside the providers. Optional `.env`:

```
PORT=4173
TMDB_API_KEY=your_tmdb_v3_key
PROVIDER_TIMEOUT_MS=28000
PROVIDER_CONCURRENCY=8
```

## Test

```powershell
npm test
```

Boots the server on port 4199 and checks:
- registry: all 29 providers loaded, manifest metadata present
- TMDB: trending, search, title details, TV season episodes
- live providers on Fight Club (TMDB 550): `moviebox`, `castle`, `4khdhub`, `torrentio`, `moviesdrive`
- aggregate `/api/streams`
- TV provider on Game of Thrones S1E3
- media proxy: range bytes + m3u8 rewriting
- static UI served

## Layout

```
cinehound/
├─ server.js               HTTP server + API + media proxy + provider runner (default export = handler for Vercel)
├─ vercel.json             function config: maxDuration 60, includeFiles for providers/worker/manifest/ui
├─ worker.js               per-provider worker thread (crash/timeout isolation)
├─ providers/              29 Nuvio providers (moviebox require patched to crypto-js)
├─ providers-manifest.json metadata (descriptions, types, formats, logos)
├─ ui/
│  ├─ index.html           shell, player modal
│  ├─ styles.css           dark ember theme, responsive
│  └─ app.js               hash SPA: trending, search, title, hunt, player
├─ test/run.js             end-to-end smoke test
└─ package.json
```

## API

| Route | What it does |
|---|---|
| `GET /api/health` | status, provider count, TMDB key flag |
| `GET /api/providers` | full provider registry with metadata |
| `GET /api/trending` | TMDB trending this week (normalized) |
| `GET /api/search?q=` | TMDB multi search |
| `GET /api/title/:type/:id` | TMDB details (`movie` / `tv`), seasons, IMDb id |
| `GET /api/season?tmdb=&s=` | episode list for a TV season |
| `GET /api/stream?tmdb=&type=&s=&e=&provider=` | **one** provider — used by the UI for live progressive results |
| `GET /api/streams?tmdb=&type=&s=&e=&providers=a,b` | **aggregated** fan-out across providers, deduped + sorted |
| `GET /api/proxy?u=&h=` | streams upstream bytes with provider headers; forwards Range; rewrites M3U8 keys/segments and DASH manifests to stay on the proxy |

## Features

- **Discover** — trending hero + poster grid (TMDB posters/backdrops, ratings, years).
- **Search** — multi-search movies + series, 2:3 poster grid.
- **Title page** — backdrop hero, poster, rating, runtime, genres, overview; TV season selector + episode cards from TMDB; per-provider checkbox picker (28 for movies / subset for TV).
- **Hunt streams** — fires one request per selected provider in parallel; each provider group appears as soon as it finishes with stream count, timing, quality-sorted rows, or its error.
- **Stream rows** — quality badge (4K/1080p/720p/CAM), cleaned filename, container kind, size, subtitle count, headers flag; **Play / Copy / Open**. Playable kinds (MP4, HLS) sort above MKV/DASH/download pages.
- **Providers page** — all 29 providers with description, supported types, formats, max resolution, logo.
- **Robustness** — provider runs in a worker thread with 28s timeout + 384 MB heap cap; hangs/crashes become a group error, server stays up.

## Playback behavior (no accidental downloads)

| Stream kind | How it plays |
|---|---|
| `mp4` | Direct from the CDN in `<video>` — the browser streams it with `Range` requests. No server hop, no download. |
| `m3u8` | hls.js direct; on a fatal error it silently retries through `/api/proxy` (playlist, segments and keys rewritten to stay on the proxy). |
| `mkv` | Direct first, then proxy. Most MKV rips are HEVC/DTS, which browsers can't decode — the stage says so and offers the original link. |
| `dash` | Panel explaining browsers can't decode MPEG-DASH, with *Open original*. |
| `page` | **Never loaded in an iframe.** These are download/landing pages (hubcloud, etc.); playing them just triggers a file download. The stage shows *Open original* / *Copy link* instead. |

The proxy always answers with a real media `Content-Type` (sniffed from the URL when the CDN sends `application/octet-stream`) and `Content-Disposition: inline`, so a browser can't turn a proxied stream into a file download.

## Provider notes

- `desiflix`, `movix`, `topcartoons`, `vidrock` only assign `globalThis.getStreams` (no `module.exports`) — `worker.js` handles both.
- `moviebox.js` originally required `../../chole_bhature-metasorter-addon/node_modules/crypto-js`; patched to `require("crypto-js")`.
- `torrentio` returns magnet/torrent entries which are not browser-playable — they are dropped by normalization; some providers intermittently return 0 streams or fail depending on upstream sites, which the UI surfaces per group.
