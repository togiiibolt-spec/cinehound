/* Cinehound frontend — hash SPA, zero build step. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const app = $("#app");

const fmtRuntime = (m) => {
  if (!m) return "";
  const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h}h ${r}m` : `${r}m`;
};
const fmtDate = (s) => (s ? new Date(s + "T00:00:00").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

const API_BASE = String(window.CINEHOUND_API_BASE || "").replace(/\/+$/, "");

async function api(path) {
  const r = await fetch(`${API_BASE}${path}`);
  let data = null;
  try { data = await r.json(); } catch {}
  if (!r.ok) throw new Error((data && data.error) || `Request failed (${r.status})`);
  return data;
}

let toastTimer = 0;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), 2200);
}

function setNav(name) {
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.nav === name));
}

/* ── providers cache ─────────────────────────────────────── */
const store = { providers: null, providerMap: new Map() };
async function loadProviders() {
  if (store.providers) return store.providers;
  const data = await api("/api/providers");
  store.providers = data.providers || [];
  store.providerMap = new Map(store.providers.map((p) => [p.id, p]));
  const fc = $("#footCount");
  if (fc) fc.textContent = store.providers.length;
  return store.providers;
}

/* ── shared markup ───────────────────────────────────────── */
function card(item) {
  const poster = item.poster
    ? `<img loading="lazy" src="${esc(item.poster)}" alt="${esc(item.title)}" onerror="this.remove()" />`
    : "";
  return `<a class="card" href="#/title/${item.type}/${item.tmdbId}">
    <div class="poster">
      <span class="empty-poster">${esc((item.title || "?").slice(0, 1))}</span>
      ${poster}
      <span class="type">${item.type === "tv" ? "Series" : "Movie"}</span>
      ${item.rating ? `<span class="badge">★ ${esc(item.rating)}</span>` : ""}
    </div>
    <div class="card-meta">
      <div class="card-title">${esc(item.title)}</div>
      <div class="card-sub">${item.year ? `<span>${esc(item.year)}</span>` : ""}</div>
    </div>
  </a>`;
}
/* poster fallback: img sits above the mono letter, so if it loads the letter hides */

function grid(items) {
  return `<div class="grid">${items.map(card).join("")}</div>`;
}

/* ── views ───────────────────────────────────────────────── */
async function viewHome() {
  setNav("home");
  app.innerHTML = `<div class="state"><span class="spinner"></span>Loading trending…</div>`;
  try {
    const { items = [] } = await api("/api/trending");
    if (!items.length) {
      app.innerHTML = `<div class="state">Nothing trending right now.</div>`;
      return;
    }
    const hero = items[0];
    const rest = items.slice(1);
    app.innerHTML = `
      <section class="hero">
        <div class="hero-bg">${hero.backdrop ? `<img src="${esc(hero.backdrop)}" alt="" />` : ""}</div>
        <div class="hero-in">
          <span class="eyebrow">Trending this week</span>
          <h1>${esc(hero.title)}</h1>
          ${hero.overview ? `<p>${esc(hero.overview)}</p>` : ""}
          <div class="hero-actions">
            <a class="btn btn-primary" href="#/title/${hero.type}/${hero.tmdbId}">▶ Hunt streams</a>
            <a class="btn btn-ghost" href="#/providers">Browse ${store.providers?.length || ""} providers</a>
          </div>
        </div>
      </section>
      <div class="sec-head"><h2>Trending now</h2><span>${rest.length + 1} titles</span></div>
      ${grid([hero, ...rest].slice(1))}
    `;
  } catch (err) {
    app.innerHTML = `<div class="state err">Couldn't load trending: ${esc(err.message)}</div>`;
  }
}

async function viewSearch(q) {
  setNav("");
  $("#q").value = q;
  if (!q) {
    app.innerHTML = `<div class="state">Type something in the search box — a movie, a series, anything.</div>`;
    return;
  }
  app.innerHTML = `<div class="state"><span class="spinner"></span>Searching “${esc(q)}”…</div>`;
  try {
    const { items = [] } = await api(`/api/search?q=${encodeURIComponent(q)}`);
    document.title = `${q} — Cinehound`;
    app.innerHTML = `
      <div class="sec-head" style="margin-top:28px"><h2>Results for “${esc(q)}”</h2><span>${items.length} title${items.length === 1 ? "" : "s"}</span></div>
      ${items.length ? grid(items) : `<div class="state">Nothing matched that search.</div>`}
    `;
  } catch (err) {
    app.innerHTML = `<div class="state err">Search failed: ${esc(err.message)}</div>`;
  }
}

async function viewProviders() {
  setNav("providers");
  app.innerHTML = `<div class="state"><span class="spinner"></span>Loading providers…</div>`;
  try {
    const providers = await loadProviders();
    const cats = [...new Set(providers.map((p) => p.category))];
    app.innerHTML = `
      <div class="sec-head" style="margin-top:28px"><h2>Provider fleet</h2><span>${providers.length} providers · ${cats.join(" / ")}</span></div>
      <div class="prov-grid">
        ${providers
          .map(
            (p) => `<div class="prov-card">
              <div class="prov-top">
                ${p.logo ? `<img class="prov-logo" src="${esc(p.logo)}" alt="" onerror="this.style.display='none'" />` : ""}
                <div>
                  <div class="prov-name">${esc(p.name)}</div>
                  <div class="card-sub">${esc(p.id)}</div>
                </div>
              </div>
              <div class="prov-desc">${esc(p.description || "Stream provider")}</div>
              <div class="prov-tags">
                ${p.types.map((t) => `<span class="tag ${t === "tv" ? "t-tv" : "t-movie"}">${t === "tv" ? "Series" : "Movie"}</span>`).join("")}
                ${p.maxResolution ? `<span class="tag t-res">${esc(p.maxResolution)}</span>` : ""}
                ${(p.formats || []).slice(0, 3).map((f) => `<span class="tag">${esc(f.toUpperCase())}</span>`).join("")}
              </div>
            </div>`
          )
          .join("")}
      </div>
    `;
  } catch (err) {
    app.innerHTML = `<div class="state err">Couldn't load providers: ${esc(err.message)}</div>`;
  }
}

/* ── title detail + stream hunting ───────────────────────── */
const huntState = { token: 0, season: 1, episode: 1, episodes: [], selected: null, title: null };

async function viewTitle(type, id) {
  setNav("");
  app.innerHTML = `<div class="state"><span class="spinner"></span>Loading title…</div>`;
  try {
    const [{ title }, providers] = await Promise.all([api(`/api/title/${type}/${id}`), loadProviders()]);
    huntState.title = title;
    huntState.token++;
    huntState.selected = new Set(providers.filter((p) => p.types.includes(type)).map((p) => p.id));
    huntState.season = title.seasons?.find((s) => s.season > 0)?.season || 1;
    huntState.episode = 1;
    huntState.episodes = [];
    document.title = `${title.title} — Cinehound`;

    const usable = providers.filter((p) => p.types.includes(type));
    app.innerHTML = `
      <a class="back" href="#/">← Back to discover</a>
      <section class="detail">
        <div class="detail-bg">${title.backdrop ? `<img src="${esc(title.backdrop)}" alt="" />` : ""}</div>
        <div class="detail-in">
          <div class="detail-poster">
            ${title.poster ? `<img src="${esc(title.poster)}" alt="${esc(title.title)}" />` : `<span class="empty-poster">${esc(title.title.slice(0, 1))}</span>`}
          </div>
          <div class="detail-info">
            <span class="eyebrow">${title.type === "tv" ? "Series" : "Movie"}${title.tagline ? ` · ${esc(title.tagline)}` : ""}</span>
            <h1>${esc(title.title)}</h1>
            <div class="meta">
              ${title.rating ? `<span class="chip rating">★ ${esc(title.rating)} <small>(${title.votes})</small></span>` : ""}
              ${title.year ? `<span class="chip">${esc(title.year)}</span>` : ""}
              ${title.runtime ? `<span class="chip">${esc(fmtRuntime(title.runtime))}</span>` : ""}
              ${title.isTv ? `<span class="chip acc">${title.seasons.length} season${title.seasons.length === 1 ? "" : "s"}</span>` : ""}
              ${title.genres.map((g) => `<span class="chip">${esc(g)}</span>`).join("")}
              ${title.imdbId ? `<span class="chip">IMDb ${esc(title.imdbId)}</span>` : ""}
            </div>
            ${title.overview ? `<p class="overview">${esc(title.overview)}</p>` : ""}
          </div>
        </div>
      </section>

      ${
        title.isTv
          ? `<section class="panel">
              <div class="panel-head">
                <h2>Episodes <small id="epCount"></small></h2>
                <div class="ep-controls" style="margin:0">
                  <label for="seasonSel">Season</label>
                  <select class="select" id="seasonSel">
                    ${title.seasons.map((s) => `<option value="${s.season}">${esc(s.name)} (${s.episodes} ep)</option>`).join("")}
                  </select>
                </div>
              </div>
              <div class="ep-grid" id="epGrid"><div class="state" style="padding:12px 0"><span class="spinner"></span>Loading episodes…</div></div>
            </section>`
          : ""
      }

      <section class="panel">
        <div class="panel-head">
          <h2>Providers <small>${usable.length} can serve this ${title.isTv ? "series" : "movie"}</small></h2>
          <div class="pick-actions">
            <button type="button" id="pickAll">Select all</button>
            <button type="button" id="pickNone">Clear</button>
          </div>
        </div>
        <div class="prov-picker" id="provPicker">
          ${usable
            .map(
              (p) => `<label class="prov-chip" title="${esc(p.description)}">
                <input type="checkbox" data-prov="${esc(p.id)}" checked />
                ${esc(p.name)}
              </label>`
            )
            .join("")}
        </div>
        <div class="hunt-row">
          <button class="btn btn-primary" id="huntBtn">⚡ Hunt streams</button>
          <span class="hunt-status" id="huntStatus">Pick providers, hit hunt. Each one runs in its own sandbox.</span>
        </div>
      </section>

      <section class="panel" id="streamsPanel" hidden>
        <div class="panel-head">
          <h2>Streams <small id="streamsMeta"></small></h2>
          <span class="hunt-status" id="huntClock"></span>
        </div>
        <div class="streams-summary" id="streamsSummary"></div>
        <div id="groups"></div>
      </section>
    `;

    $("#pickAll").addEventListener("click", () => {
      $$("#provPicker input").forEach((i) => (i.checked = true));
    });
    $("#pickNone").addEventListener("click", () => {
      $$("#provPicker input").forEach((i) => (i.checked = false));
    });
    $("#huntBtn").addEventListener("click", hunt);

    if (title.isTv) {
      const sel = $("#seasonSel");
      sel.addEventListener("change", () => {
        huntState.season = Number(sel.value) || 1;
        huntState.episode = 1;
        loadEpisodes(Number(sel.value) || 1);
      });
      await loadEpisodes(huntState.season);
    }
    huntState.hunt = hunt;
    huntState.refreshEpisodes = loadEpisodes;
  } catch (err) {
    app.innerHTML = `<div class="state err">Couldn't load title: ${esc(err.message)}</div>`;
  }
}

async function loadEpisodes(season) {
  const gridEl = $("#epGrid");
  if (!gridEl) return;
  gridEl.innerHTML = `<div class="state" style="padding:12px 0"><span class="spinner"></span>Loading episodes…</div>`;
  try {
    const { episodes } = await api(`/api/season?tmdb=${huntState.title.tmdbId}&s=${season}`);
    huntState.episodes = episodes || [];
    $("#epCount").textContent = `${huntState.episodes.length} episodes · Season ${season}`;
    if (!huntState.episodes.length) {
      gridEl.innerHTML = `<div class="state" style="padding:10px 0">No episode list for this season.</div>`;
      return;
    }
    gridEl.innerHTML = huntState.episodes
      .map(
        (ep) => `<button type="button" class="ep-card${ep.episode === huntState.episode ? " on" : ""}" data-ep="${ep.episode}">
          <span class="ep-num">${ep.episode}</span>
          <span class="ep-txt"><b>${esc(ep.name)}</b><small>${[ep.airDate, ep.runtime ? fmtRuntime(ep.runtime) : "", ep.rating ? `★ ${ep.rating}` : ""].filter(Boolean).join(" · ")}</small></span>
        </button>`
      )
      .join("");
    gridEl.addEventListener("click", (e) => {
      const btn = e.target.closest(".ep-card");
      if (!btn) return;
      huntState.episode = Number(btn.dataset.ep) || 1;
      $$(".ep-card", gridEl).forEach((b) => b.classList.toggle("on", b === btn));
    });
  } catch (err) {
    gridEl.innerHTML = `<div class="state err" style="padding:10px 0">Couldn't load episodes: ${esc(err.message)}</div>`;
  }
}

/* pretty stream title */
function prettyTitle(raw) {
  const t = String(raw || "");
  const m = t.match(/📄\s*(.+?)(?:\s*[🌐📦🏷💎👥]|$)/);
  if (m) return m[1].trim();
  return t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ").replace(/\s+/g, " ").trim() || "Stream";
}
function qClass(q) {
  const s = String(q || "").toLowerCase();
  if (/4k|2160/.test(s)) return "q4k";
  if (/1080/.test(s)) return "q1080";
  if (/720/.test(s)) return "q720";
  if (/cam|480|360/.test(s)) return "qcam";
  return "";
}

async function hunt() {
  const panel = $("#streamsPanel");
  const groupsEl = $("#groups");
  const summaryEl = $("#streamsSummary");
  const statusEl = $("#huntStatus");
  const btn = $("#huntBtn");
  const picked = $$("#provPicker input:checked").map((i) => i.dataset.prov);
  if (!picked.length) {
    toast("Pick at least one provider");
    return;
  }
  const token = ++huntState.token;
  const t0 = performance.now();
  panel.hidden = false;
  btn.disabled = true;
  panel.scrollIntoView({ behavior: "smooth", block: "start" });

  const { title } = huntState;
  const { tmdbId, type } = title;
  const s = type === "tv" ? huntState.season : "";
  const e = type === "tv" ? huntState.episode : "";
  const label = type === "tv" ? `${title.title} · S${s}E${e}` : title.title;

  groupsEl.innerHTML = picked
    .map((id) => {
      const p = store.providerMap.get(id);
      return `<div class="group wait" data-p="${esc(id)}">
        <div class="group-head"><span class="g-dot"></span><span class="g-name">${esc(p?.name || id)}</span><span class="g-count">searching…</span></div>
      </div>`;
    })
    .join("");

  let done = 0, found = 0;
  const updateSummary = () => {
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    summaryEl.innerHTML = `
      <span class="sum-pill"><b>${found}</b> stream${found === 1 ? "" : "s"}</span>
      <span class="sum-pill"><b>${done}</b> / ${picked.length} providers done</span>
      <span class="sum-pill">${secs}s</span>`;
    $("#huntClock").textContent = done < picked.length ? `hunting… ${done}/${picked.length}` : `finished in ${secs}s`;
    statusEl.innerHTML = `<b>${label}</b> — ${picked.length} provider${picked.length === 1 ? "" : "s"} queried in parallel.`;
  };
  summaryEl.innerHTML = "";
  updateSummary();

  // Each provider is its own request; cap how many fly at once so a 66-provider
  // hunt doesn't stampede the edge function (or the browser's connection pool).
  const HUNT_CONCURRENCY = 5;
  let cursor = 0;
  async function hunter() {
    while (cursor < picked.length) {
      const id = picked[cursor++];
      const groupEl = groupsEl.querySelector(`.group[data-p="${CSS.escape(id)}"]`);
      try {
        const qs = new URLSearchParams({ tmdb: String(tmdbId), type, provider: id });
        if (type === "tv") { qs.set("s", String(s)); qs.set("e", String(e)); }
        const data = await api(`/api/stream?${qs}`);
        if (token !== huntState.token) return;
        done++;
        found += data.count || 0;
        renderGroup(groupEl, data);
      } catch (err) {
        if (token !== huntState.token) return;
        done++;
        renderGroup(groupEl, { id, name: store.providerMap.get(id)?.name || id, streams: [], error: err.message });
      }
      updateSummary();
    }
  }
  await Promise.all(Array.from({ length: Math.min(HUNT_CONCURRENCY, picked.length) }, hunter));

  if (token !== huntState.token) return;
  btn.disabled = false;
  $("#streamsMeta").textContent = `${found} stream${found === 1 ? "" : "s"} across ${picked.length} providers`;
  if (!found) {
    groupsEl.insertAdjacentHTML(
      "beforeend",
      `<div class="state" style="padding:16px 4px">No streams came back. Try more providers, another season/episode, or a different title.</div>`
    );
  }
}

function kindRank(kind) {
  return { mp4: 0, webm: 0, m3u8: 1, dash: 2, mkv: 3, page: 4 }[kind] ?? 5;
}

function renderGroup(groupEl, data) {
  if (!groupEl) return;
  // Browsers stream MP4 and HLS natively; MKV/DASH often need codecs they lack,
  // and page links are download pages — surface the playable ones first.
  const streams = (data.streams || [])
    .slice()
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
  groupEl.className = `group ${streams.length ? "ok" : data.error ? "err" : "ok"}`;
  groupEl.innerHTML = `
    <div class="group-head">
      <span class="g-dot"></span>
      <span class="g-name">${esc(data.name || data.id)}</span>
      <span class="g-count">${streams.length ? `${streams.length} stream${streams.length === 1 ? "" : "s"} · ${data.ms}ms` : data.error ? "failed" : "no streams"}</span>
    </div>
    ${
      streams.length
        ? `<div class="group-body">${streams.map(streamRow).join("")}</div>`
        : `<div class="group-msg ${data.error ? "bad" : ""}">${data.error ? `Error: ${esc(data.error)}` : "Nothing playable returned for this request."}</div>`
    }`;
  const body = groupEl.querySelector(".group-body");
  if (body) {
    body.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const row = btn.closest(".srow");
      const stream = streams[Number(row.dataset.i)];
      if (!stream) return;
      const act = btn.dataset.act;
      if (act === "play") playStream(stream);
      else if (act === "copy") copyText(stream.url, btn);
      else if (act === "open") window.open(stream.url, "_blank", "noopener");
    });
  }
}

function streamRow(s, i) {
  const qc = qClass(s.quality);
  const sub = s.subtitles?.length ? `${s.subtitles.length} subtitle${s.subtitles.length === 1 ? "" : "s"}` : "";
  return `<div class="srow" data-i="${i}">
    <span class="qbadge ${qc}">${esc(s.quality || s.kind.toUpperCase())}</span>
    <div class="srow-main">
      <div class="srow-title" title="${esc(s.title)}">${esc(prettyTitle(s.title))}</div>
      <div class="srow-meta">
        <span>${esc(s.kind.toUpperCase())}</span>
        ${s.size ? `<span>${esc(s.size)}</span>` : ""}
        ${sub ? `<span>${esc(sub)}</span>` : ""}
        ${s.headers && Object.keys(s.headers).length ? `<span>with headers</span>` : ""}
      </div>
    </div>
    <div class="srow-actions">
      <button type="button" class="sbtn play" data-act="play">▶ Play</button>
      <button type="button" class="sbtn copy" data-act="copy">Copy</button>
      <button type="button" class="sbtn" data-act="open">↗</button>
    </div>
  </div>`;
}

/* ── media proxy helpers ─────────────────────────────────── */
function headersParam(headers) {
  const bytes = new TextEncoder().encode(JSON.stringify(headers || {}));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function proxyUrl(rawUrl, headers) {
  const hasHeaders = headers && Object.keys(headers).length;
  return `${API_BASE}/api/proxy?u=${encodeURIComponent(rawUrl)}${hasHeaders ? `&h=${headersParam(headers)}` : ""}`;
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied stream URL");
    if (btn) {
      btn.classList.add("msg-active");
      const old = btn.textContent;
      btn.textContent = "Copied";
      setTimeout(() => { btn.classList.remove("msg-active"); btn.textContent = old; }, 1400);
    }
  } catch {
    toast("Clipboard blocked — use Open instead");
  }
}

/* ── player modal ────────────────────────────────────────── */
const modal = $("#playerModal");
const video = $("#plVideo");
const frame = $("#plFrame");
const msgEl = $("#plMsg");
let hls = null;
let current = null;
let usingProxy = false;
let directGuard = 0;

function cleanupPlayer() {
  if (hls) { try { hls.destroy(); } catch {} hls = null; }
  clearTimeout(directGuard);
  try { video.pause(); } catch {}
  video.removeAttribute("src");
  $$("track", video).forEach((t) => t.remove());
  while (video.firstChild) video.removeChild(video.firstChild);
  try { video.load(); } catch {}
  frame.src = "about:blank";
  msgEl.hidden = true;
  msgEl.innerHTML = "";
}

function stageMessage(html) {
  msgEl.innerHTML = `<div class="stage-inner">${html}</div>`;
  msgEl.hidden = false;
}
function hideStageMessage() {
  msgEl.hidden = true;
  msgEl.innerHTML = "";
}

function addSubtitleTracks(s) {
  (s.subtitles || []).slice(0, 12).forEach((sub) => {
    const tr = document.createElement("track");
    tr.kind = "subtitles";
    tr.label = sub.name || sub.language || "Subtitle";
    tr.srclang = (sub.language || "en").slice(0, 2).toLowerCase();
    tr.src = proxyUrl(sub.url, sub.headers || s.headers);
    video.appendChild(tr);
  });
}

/* Single-file streams (mp4/mkv) play straight from the CDN so the browser streams
 * them natively with range requests — never downloaded through the server. */
function startFile(s) {
  const note = $("#plNote");
  usingProxy = false;
  video.hidden = false;
  frame.hidden = true;
  hideStageMessage();
  note.textContent = s.kind === "mkv" ? "MKV container — plays only if the codecs inside are H.264/AAC." : "";
  video.src = s.url;
  video.load();
  video.play().catch(() => {});
  clearTimeout(directGuard);
  directGuard = setTimeout(() => {
    if (current !== s || usingProxy) return;
    if (video.readyState >= 1 || video.networkState === 2) return;
    offerProxy(s, "The direct link didn't start — the CDN may want a referer.");
  }, 7000);
}

function offerProxy(s, reason) {
  clearTimeout(directGuard);
  try { video.pause(); } catch {}
  stageMessage(`
    <b>Couldn't play that link directly</b>
    <p>${esc(reason)}</p>
    <div class="stage-actions">
      <button type="button" class="btn btn-primary" id="stageProxy">Retry through proxy</button>
      <a class="btn btn-ghost" href="${esc(s.url)}" target="_blank" rel="noreferrer">Open original ↗</a>
    </div>
  `);
  msgEl.querySelector("#stageProxy")?.addEventListener("click", () => {
    hideStageMessage();
    startProxy(s);
  });
}

function startProxy(s) {
  usingProxy = true;
  const note = $("#plNote");
  video.hidden = false;
  frame.hidden = true;
  hideStageMessage();
  if (s.kind === "m3u8") return startHls(s, true);
  note.textContent = "Proxy playback — large files may buffer before starting.";
  video.src = proxyUrl(s.url, s.headers);
  video.load();
  video.play().catch(() => {});
}

function startHls(s, viaProxy) {
  usingProxy = viaProxy;
  video.hidden = false;
  frame.hidden = true;
  hideStageMessage();
  const note = $("#plNote");
  note.textContent = viaProxy ? "HLS via proxy…" : "HLS direct…";
  if (hls) { try { hls.destroy(); } catch {} hls = null; }
  const src = viaProxy ? proxyUrl(s.url, s.headers) : s.url;

  if (!window.Hls || !window.Hls.isSupported()) {
    // Safari & friends: native HLS, plays cross-origin without CORS.
    video.src = src;
    video.play().catch(() => {});
    return;
  }
  hls = new window.Hls({ maxBufferLength: 30, enableWorker: true });
  hls.loadSource(src);
  hls.attachMedia(video);
  hls.on(window.Hls.Events.ERROR, (_, d) => {
    if (!d || !d.fatal) return;
    if (!viaProxy) {
      note.textContent = "HLS blocked directly — retrying through proxy…";
      setTimeout(() => {
        if (current === s) startHls(s, true);
      }, 0);
    } else {
      note.textContent = "HLS playback failed — try Open original.";
      offerProxy(s, "This stream's segments didn't load through the proxy.");
    }
  });
  video.play().catch(() => {});
}

function playStream(s) {
  current = s;
  usingProxy = false;
  cleanupPlayer();
  modal.hidden = false;
  $("#plTitle").textContent = prettyTitle(s.title);
  $("#plMeta").textContent = `${s.providerName} · ${s.quality || "quality auto"} · ${s.kind.toUpperCase()}`;
  $("#plOpen").href = s.url;
  $("#plCopy").onclick = () => copyText(s.url);
  $("#plNote").textContent = "";

  if (s.kind === "page") {
    // These are download/landing pages (hubcloud etc.) — auto-loading them
    // triggers a file download instead of playback.
    video.hidden = true;
    frame.hidden = true;
    stageMessage(`
      <b>This link is a download page, not a video file</b>
      <p>Playing it inline would just start a download. Open the original page to grab the file, or pick another stream from this provider.</p>
      <div class="stage-actions">
        <a class="btn btn-primary" href="${esc(s.url)}" target="_blank" rel="noreferrer">Open original ↗</a>
        <button type="button" class="btn btn-ghost" id="stageCopy">Copy link</button>
      </div>
    `);
    msgEl.querySelector("#stageCopy")?.addEventListener("click", () => copyText(s.url));
    $("#plNote").textContent = "Download page — nothing to stream here.";
    return;
  }

  if (s.kind === "dash") {
    video.hidden = true;
    frame.hidden = true;
    stageMessage(`
      <b>MPEG-DASH stream</b>
      <p>Browsers can't play this container natively. Open the original in a DASH-capable player.</p>
      <div class="stage-actions"><a class="btn btn-primary" href="${esc(s.url)}" target="_blank" rel="noreferrer">Open original ↗</a></div>
    `);
    return;
  }

  addSubtitleTracks(s);

  if (s.kind === "m3u8") {
    startHls(s, false);
    return;
  }
  startFile(s);
}

video.addEventListener("error", () => {
  if (!current) return;
  const s = current;
  if (usingProxy) {
    // Proxy playback failed too: this container's codecs are almost certainly
    // outside what the browser decodes (typical for MKV/HEVC/DTS rips).
    stageMessage(`
      <b>This file's codecs aren't playable in a browser</b>
      <p>${s.kind === "mkv" ? "MKV rips usually carry HEVC video or DTS audio, which Chrome can't decode." : "The browser rejected this stream."} Open the original in a desktop player (VLC, mpv, Infuse) or pick another stream.</p>
      <div class="stage-actions">
        <a class="btn btn-primary" href="${esc(s.url)}" target="_blank" rel="noreferrer">Open original ↗</a>
        <button type="button" class="btn btn-ghost" id="stageCopy2">Copy link</button>
      </div>
    `);
    msgEl.querySelector("#stageCopy2")?.addEventListener("click", () => copyText(s.url));
    $("#plNote").textContent = "Not browser-playable — use a desktop player.";
    return;
  }
  offerProxy(s, s.kind === "mkv"
    ? "MKV needs the proxy to get the right container headers — retry through it."
    : "This link needs the provider's headers — retry through the proxy.");
});


function closePlayer() {
  if (modal.hidden) return;
  cleanupPlayer();
  modal.hidden = true;
  current = null;
}

$("#plClose").addEventListener("click", closePlayer);
modal.addEventListener("click", (e) => { if (e.target === modal) closePlayer(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePlayer(); });

/* ── router ──────────────────────────────────────────────── */
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, qs = ""] = raw.split("?");
  return { seg: path.split("/").filter(Boolean), params: new URLSearchParams(qs) };
}

async function route() {
  closePlayer();
  window.scrollTo(0, 0);
  const { seg, params } = parseHash();
  const top = seg[0] || "";
  try {
    if (top === "search") return viewSearch((params.get("q") || "").trim());
    if (top === "providers") return viewProviders();
    if (top === "title") return viewTitle(seg[1] === "tv" ? "tv" : "movie", seg[2] || "");
    return viewHome();
  } catch (err) {
    app.innerHTML = `<div class="state err">Something broke: ${esc(err.message)}</div>`;
  }
}

$("#searchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("#q").value.trim();
  if (q) location.hash = `#/search?q=${encodeURIComponent(q)}`;
});

window.addEventListener("hashchange", route);
loadProviders().catch(() => {});
route();
