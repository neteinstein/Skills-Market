// Skills Market edge Worker.
// Serves the static site straight from the public GitHub repo (raw.githubusercontent.com), cached at the edge.
// Merged votes and catalog refreshes go live without a redeploy. SOURCE_REFS is tried in order (comma-separated).
const TYPES = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
};
// Only these paths are ever proxied: no path traversal, no serving workflow files or scripts.
const ALLOW = /^\/(index\.html|AGENTS\.md|assets\/[\w.-]+|data\/(skills|votes|manual|security)\.json|skills\/[\w-]+\/(SKILL\.md|(scripts|references|assets)\/[\w-]+\.[\w]+))$/;

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    const url = new URL(request.url);
    let path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (path.toLowerCase() === "/agents.md" || path === "/rules") path = "/AGENTS.md";
    if (!ALLOW.test(path)) {
      return path.includes(".") ? new Response("Not found 🤖", { status: 404 }) : Response.redirect(url.origin + "/", 302);
    }

    const cache = caches.default;
    const key = new Request(url.origin + path);
    const hit = await cache.match(key);
    if (hit) return hit;

    const ttl = path.startsWith("/data/") ? 300 : 120;
    for (const ref of (env.SOURCE_REFS || "main").split(",").map((r) => r.trim()).filter(Boolean)) {
      const upstream = await fetch(`https://raw.githubusercontent.com/${env.SOURCE_REPO}/refs/heads/${ref}${path}`, {
        cf: { cacheTtl: 60, cacheEverything: true },
      });
      if (!upstream.ok) continue;
      const res = new Response(upstream.body, {
        headers: {
          "content-type": TYPES[path.split(".").pop()] || "application/octet-stream",
          "cache-control": `public, max-age=${ttl}`,
          "access-control-allow-origin": "*",
          "x-content-type-options": "nosniff",
          "x-source-ref": ref,
        },
      });
      ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }
    return new Response("Not found 🤖", { status: 404 });
  },
};
