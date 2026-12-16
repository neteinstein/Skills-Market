// Skills Market edge Worker.
// Serves the static site straight from the public GitHub repo (raw.githubusercontent.com), cached at the edge.
// Merged changes and catalog refreshes go live without a redeploy. SOURCE_REFS is tried in order (comma-separated).
// /api/* is the usage-vote API (worker/usage.js) on the USAGE_DB D1 database, plus /api/search (Skill Scout's ranking
// over data/search.json, for agents without Node); changing it needs a redeploy.
import { aggregate, challenge, HttpError, register, report } from "./usage.js";
import { buildCorpus, corpusFromPack, detail, detailText, search, toJson, toText } from "../skills/skill-scout/scripts/scout.mjs";

const TYPES = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  mp4: "video/mp4",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
};
// Large media: buffered so it can be cached whole with a length and served in byte ranges.
const MEDIA = new Set(["mp4"]);

// A single "bytes=a-b", "bytes=a-" or "bytes=-n" range over a buffer (what video players send).
export function rangeResponse(buf, range, headers) {
  const size = buf.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let start, end;
  if (m && m[1] !== "") (start = Number(m[1])), (end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1));
  else if (m && m[2] !== "") (start = Math.max(0, size - Number(m[2]))), (end = size - 1);
  if (start === undefined || start > end || start >= size) {
    return new Response(null, { status: 416, headers: { ...headers, "content-length": "0", "content-range": `bytes */${size}` } });
  }
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}` },
  });
}

// Only these paths are ever proxied: no path traversal, no serving workflow files or scripts.
const ALLOW = /^\/(index\.html|AGENTS\.md|assets\/[\w.-]+|data\/(skills|manual|security|search|skill-index)\.json|skills\/[\w-]+\/(SKILL\.md|(scripts|references|assets)\/[\w-]+\.[\w]+))$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return api(request, env, ctx, url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    let path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (path.toLowerCase() === "/agents.md" || path === "/rules") path = "/AGENTS.md";
    if (!ALLOW.test(path)) {
      return path.includes(".") ? new Response("Not found 🤖", { status: 404 }) : Response.redirect(url.origin + "/", 302);
    }

    const cache = caches.default;
    const key = new Request(url.origin + path);
    // Video players (Safari above all) ask for byte ranges. The edge cache answers a Range lookup with a 206 itself
    // when the stored response has a Content-Length, so media is stored whole with its length.
    const range = request.headers.get("range");
    const hit = await cache.match(range ? new Request(key, { headers: { range } }) : key);
    if (hit) return hit;

    const ttl = path.startsWith("/data/") ? 300 : 120;
    for (const ref of (env.SOURCE_REFS || "main").split(",").map((r) => r.trim()).filter(Boolean)) {
      const upstream = await fetch(`https://raw.githubusercontent.com/${env.SOURCE_REPO}/refs/heads/${ref}${path}`, {
        cf: { cacheTtl: 60, cacheEverything: true },
      });
      if (!upstream.ok) continue;
      const ext = path.split(".").pop();
      const headers = {
        "content-type": TYPES[ext] || "application/octet-stream",
        "cache-control": `public, max-age=${MEDIA.has(ext) ? 86400 : ttl}`,
        "access-control-allow-origin": "*",
        "x-content-type-options": "nosniff",
        "x-source-ref": ref,
      };
      if (MEDIA.has(ext)) {
        const buf = await upstream.arrayBuffer();
        Object.assign(headers, { "accept-ranges": "bytes", "content-length": String(buf.byteLength) });
        ctx.waitUntil(cache.put(key, new Response(buf, { headers })));
        return range ? rangeResponse(buf, range, headers) : new Response(request.method === "HEAD" ? null : buf, { headers });
      }
      const res = new Response(upstream.body, { headers });
      ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }
    return new Response("Not found 🤖", { status: 404 });
  },
};

// ---- Usage votes API (see worker/usage.js) ----
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });

let catalogCache = { at: 0, set: null };
async function catalog(env) {
  if (catalogCache.set && Date.now() - catalogCache.at < 3600e3) return catalogCache.set;
  const ref = (env.SOURCE_REFS || "main").split(",")[0].trim();
  const res = await fetch(`https://raw.githubusercontent.com/${env.SOURCE_REPO}/refs/heads/${ref}/data/skills.json`, { cf: { cacheTtl: 600, cacheEverything: true } });
  if (!res.ok) return catalogCache.set || new Set();
  const { skills } = await res.json();
  catalogCache = { at: Date.now(), set: new Set(skills.map((s) => s.id.toLowerCase())) };
  return catalogCache.set;
}

async function api(request, env, ctx, url) {
  if (request.method === "OPTIONS") {
    return new Response(null, { headers: { ...JSON_HEADERS, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type, x-sm-signature" } });
  }
  if (request.method === "GET" && url.pathname === "/api/search") return searchApi(request, env, ctx, url);
  if (!env.USAGE_DB || !env.USAGE_SECRET) return json({ error: "usage votes are not configured" }, 503);
  const uctx = {
    db: env.USAGE_DB,
    secret: env.USAGE_SECRET,
    now: Date.now(),
    ip: request.headers.get("cf-connecting-ip") || "",
    asn: Number(request.cf?.asn) || 0,
    fetch: (u) => fetch(u, { cf: { cacheTtl: 86400, cacheEverything: true } }),
    catalog: () => catalog(env),
  };
  const route = `${request.method} ${url.pathname}`;
  try {
    if (route === "GET /api/usage.json") {
      const key = new Request(url.origin + "/api/usage.json");
      const hit = await caches.default.match(key);
      if (hit) return hit;
      const res = json(await aggregate(uctx), 200, { "cache-control": "public, max-age=300" });
      ctx.waitUntil(caches.default.put(key, res.clone()));
      return res;
    }
    if (route === "GET /api/challenge") return json(await challenge(uctx), 200, { "cache-control": "no-store" });
    if (route === "POST /api/install") return json(await register(uctx, await request.json().catch(() => null)), 201);
    if (route === "POST /api/use") {
      const body = await request.text();
      if (body.length > 2048) return json({ error: "body too large" }, 413);
      return json(await report(uctx, body, request.headers.get("x-sm-signature")));
    }
    return json({ error: "not found" }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "internal error" }, 500);
  }
}

// ---- Skill search (same ranking as skills/skill-scout/scripts/scout.mjs) ----
//   GET /api/search?q=playwright+e2e;browser+testing&ai=claude&limit=5[&min_stars=50][&suspicious=1][&format=text]
//   GET /api/search?detail=owner/repo[:path/to/skill][&q=words to rank a big repo's skills][&limit=40, max 300][&format=text]
// The parsed index lives in the isolate for an hour; answers are edge-cached for 5 minutes per URL.
let corpusCache = { at: 0, corpus: null };
async function searchCorpus(env, origin) {
  if (corpusCache.corpus && Date.now() - corpusCache.at < 3600e3) return corpusCache.corpus;
  const ref = (env.SOURCE_REFS || "main").split(",")[0].trim();
  const raw = (f) => fetch(`https://raw.githubusercontent.com/${env.SOURCE_REPO}/refs/heads/${ref}/data/${f}`, { cf: { cacheTtl: 300, cacheEverything: true } });
  const [res, packRes] = await Promise.all([raw("search.json"), raw("search-index.bin").catch(() => null)]);
  if (!res.ok) {
    if (corpusCache.corpus) return corpusCache.corpus;
    throw new HttpError(503, "search index unavailable");
  }
  const { rows, generated_at: stamp } = await res.json();
  // Usage votes, from the cached /api/usage.json answer when there is one (never recomputed here).
  let votes = {};
  try {
    const hit = await caches.default.match(new Request(origin + "/api/usage.json"));
    if (hit) votes = Object.fromEntries(Object.entries((await hit.json()).skills || {}).map(([k, v]) => [k.toLowerCase(), { votes: v.votes }]));
  } catch {}
  // The prebuilt index costs a few ms to load; building it here costs about a second of CPU (error 1102 on a cold
  // isolate), so that's only the fallback, for a pack that's missing or from another commit than search.json.
  let corpus = null;
  if (packRes?.ok) corpus = corpusFromPack(rows, await packRes.arrayBuffer(), stamp, votes);
  else await packRes?.body?.cancel();
  corpusCache = { at: Date.now(), corpus: corpus || buildCorpus(rows, votes) };
  return corpusCache.corpus;
}

async function searchApi(request, env, ctx, url) {
  const key = new Request(url.toString());
  const hit = await caches.default.match(key);
  if (hit) return hit;
  const p = url.searchParams;
  const text = p.get("format") === "text";
  const q = (p.get("q") || "").slice(0, 300);
  const spec = (p.get("detail") || "").slice(0, 300);
  if (!q && !spec) return json({ error: "pass q=<what you want to do> or detail=<owner/repo[:path]>" }, 400);
  let corpus;
  try {
    corpus = await searchCorpus(env, url.origin);
  } catch (e) {
    return json({ error: e.message }, e.status || 500);
  }
  let body;
  if (spec) {
    const d = await detail(corpus, spec, (u) => fetch(u, { cf: { cacheTtl: 86400, cacheEverything: true } }), q, Number(p.get("limit")) || 40);
    body = text ? detailText(d) : d;
  } else {
    const res = search(corpus, q, { ai: p.get("ai") || "", limit: Math.min(25, Math.max(1, Number(p.get("limit")) || 5)),
      minStars: Number(p.get("min_stars")) || 0, includeSuspicious: p.get("suspicious") === "1" || p.get("unsafe") === "1" });
    body = text ? toText(res) : { confidence: res.confidence, total: res.total, results: toJson(res) };
  }
  const out = text
    ? new Response(body + "\n", { headers: { ...JSON_HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } })
    : json(body, 200, { "cache-control": "public, max-age=300" });
  ctx.waitUntil(caches.default.put(key, out.clone()));
  return out;
}
