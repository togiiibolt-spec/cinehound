/* Cinehound smoke test: boots the server, checks TMDB endpoints, runs real providers, checks the proxy.
 * Run: npm test   (needs network access) */
const path = require("path");

const PORT = Number(process.env.TEST_PORT || 4199);
process.env.PORT = String(PORT);
const { server, PROVIDERS } = require(path.join(__dirname, "..", "server.js"));

const BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const results = [];

function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  ok ? pass++ : fail++;
  results.push({ ok, name, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function getJson(route, timeout = 40000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(BASE + route, { signal: ctl.signal });
    const data = await r.json();
    return { status: r.status, data };
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  console.log(`\nCinehound test run — http://127.0.0.1:${PORT}\n`);

  /* 1. health + providers */
  console.log("1 · health & registry");
  const health = await getJson("/api/health");
  check("GET /api/health is 200", health.status === 200 && health.data.ok === true);
  check("server sees all providers", health.data.providers === PROVIDERS.length, `${health.data.providers} loaded`);
  check("66 provider files present", PROVIDERS.length === 66, `${PROVIDERS.length}`);

  const provRes = await getJson("/api/providers");
  check("GET /api/providers lists fleet", provRes.status === 200 && provRes.data.providers.length === PROVIDERS.length);
  const names = provRes.data.providers.map((p) => p.id);
  check("moviebox in fleet", names.includes("moviebox"));
  check("castle in fleet", names.includes("castle"));
  check("torrentio in fleet", names.includes("torrentio"));
  check("every provider has types", provRes.data.providers.every((p) => p.types.length > 0));

  /* 2. TMDB catalog */
  console.log("\n2 · TMDB catalog");
  const trend = await getJson("/api/trending");
  check("GET /api/trending returns items", trend.status === 200 && trend.data.items.length > 10, `${trend.data.items?.length} items`);
  const search = await getJson("/api/search?q=" + encodeURIComponent("fight club"));
  check("GET /api/search finds Fight Club", search.status === 200 && search.data.items.some((i) => i.tmdbId === 550), `${search.data.items?.length} results`);
  check("search items carry poster + type", search.data.items.every((i) => i.type && i.title && i.tmdbId));
  const title = await getJson("/api/title/movie/550");
  check("GET /api/title/movie/550", title.status === 200 && title.data.title.title === "Fight Club", title.data.title?.title);
  const season = await getJson("/api/season?tmdb=1399&s=1");
  check("GET /api/season (GoT s1)", season.status === 200 && season.data.episodes.length === 10, `${season.data.episodes?.length} episodes`);

  /* 3. live providers — movie */
  console.log("\n3 · live movie providers (TMDB 550)");
  const movieProviders = ["moviebox", "castle", "dahmermovies", "desiflix", "movix"];
  const streamResults = [];
  await Promise.all(
    movieProviders.map(async (id) => {
      const t0 = Date.now();
      try {
        const r = await getJson(`/api/stream?tmdb=550&type=movie&provider=${id}`, 40000);
        streamResults.push({ id, ...r, ms: Date.now() - t0 });
      } catch (err) {
        streamResults.push({ id, status: 0, data: { error: String(err.message), streams: [] }, ms: Date.now() - t0 });
      }
    })
  );
  let totalStreams = 0;
  for (const r of streamResults) {
    const d = r.data || {};
    const n = d.count || 0;
    totalStreams += n;
    check(
      `provider ${r.id} responds`,
      r.status === 200,
      n ? `${n} stream${n === 1 ? "" : "s"} in ${r.ms}ms · sample: ${String(d.streams[0].url).slice(0, 64)}…` : `0 streams${d.error ? ` (${String(d.error).slice(0, 60)})` : ""}`
    );
  }
  check("fleet returned playable URLs", totalStreams >= 3, `${totalStreams} streams total`);
  const allStreams = streamResults.flatMap((r) => r.data?.streams || []);
  check("streams are normalized", allStreams.every((s) => s.url && s.provider && s.kind));
  check("stream URLs are absolute http(s)", allStreams.every((s) => /^https?:\/\//i.test(s.url)));
  check("Nuvio behaviorHints headers carried through", allStreams.some((s) => s.headers && Object.keys(s.headers).length > 0), `${allStreams.filter((s) => Object.keys(s.headers || {}).length).length} with headers`);

  /* 4. aggregate endpoint */
  console.log("\n4 · aggregate endpoint");
  const agg = await getJson(`/api/streams?tmdb=550&type=movie&providers=moviebox,castle`, 45000);
  check("GET /api/streams aggregates", agg.status === 200 && agg.data.total >= 1, `${agg.data.total} streams · ${agg.data.providersQueried} providers · ${agg.data.ms}ms`);
  check("aggregate counts match groups", agg.data.total === agg.data.results.reduce((a, g) => a + g.count, 0));

  /* 5. TV provider */
  console.log("\n5 · live TV provider (TMDB 1399 S1E1)");
  const tv = await getJson(`/api/stream?tmdb=1399&type=tv&s=1&e=1&provider=moviebox`, 40000);
  check("tv provider responds", tv.status === 200, tv.data.count ? `${tv.data.count} streams in ${tv.data.ms}ms` : `0 streams${tv.data.error ? ` (${tv.data.error})` : ""}`);

  /* 6. proxy */
  console.log("\n6 · media proxy");
  const direct =
    allStreams.find((s) => s.kind === "m3u8") ||
    allStreams.find((s) => s.kind === "mp4") ||
    allStreams.find((s) => s.kind === "mkv");
  if (direct) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 25000);
    const hParam = Buffer.from(JSON.stringify(direct.headers || {})).toString("base64url");
    const purl = `${BASE}/api/proxy?u=${encodeURIComponent(direct.url)}${Object.keys(direct.headers || {}).length ? `&h=${hParam}` : ""}`;
    try {
      const r = await fetch(purl, { headers: { Range: "bytes=0-2047" }, signal: ctl.signal });
      const type = r.headers.get("content-type") || "";
      const buf = Buffer.from(await r.arrayBuffer());
      check("proxy reaches upstream", r.status === 200 || r.status === 206, `HTTP ${r.status} · ${type}`);
      check("proxy returns media bytes", buf.length > 0, `${buf.length} bytes${r.status === 206 ? " (range ok)" : ""}`);
      if (direct.kind === "m3u8") {
        const text = buf.toString("utf8");
        check("m3u8 rewritten through proxy", text.includes("/api/proxy?u="), `${text.split("\n").length} lines`);
      }
    } catch (err) {
      check("proxy reaches upstream", false, String(err.message));
    }
    clearTimeout(t);
  } else {
    check("direct stream available to proxy", false, "no direct stream returned");
  }

  /* 7. static UI */
  console.log("\n7 · web UI");
  const html = await fetch(BASE + "/").then((r) => r.text());
  check("GET / serves Cinehound", html.includes("CINE<b>HOUND</b>") && html.includes("/app.js"));
  const js = await fetch(BASE + "/app.js").then((r) => r.text());
  check("GET /app.js served", js.length > 2000 && js.includes("Hunt streams"));

  /* summary */
  console.log("\n────────────────────────────────────────");
  console.log(`  ${pass} passed, ${fail} failed`);
  console.log("────────────────────────────────────────\n");
  if (process.env.TEST_VERBOSE) {
    for (const r of results) console.log(`${r.ok ? "ok " : "FAIL"} ${r.name} ${r.detail ? "— " + r.detail : ""}`);
  }

  server.close();
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("test crashed:", err);
  try { server.close(); } catch {}
  process.exit(1);
});
