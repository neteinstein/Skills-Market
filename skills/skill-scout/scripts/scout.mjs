#!/usr/bin/env node
// Skill Scout search: ranks individual skills in the Skills Market catalog against what the user wants to do.
//   node scout.mjs "write playwright e2e tests" [--ai claude] [--limit 5] [--min-stars 50] [--json] [--refresh]
//   [--include-suspicious]  also show 🚨 suspicious repos (hidden by default; only when the user asks for them)
//   node scout.mjs "playwright e2e tests; browser testing"     several phrasings in one call (split on ; or |)
//   node scout.mjs --detail owner/repo[:path/to/skill]          one repo's skills, or one skill's files and pinned URLs
// No dependencies (Node 18+). Downloads the search index once and caches it for 6 hours.
// The ranking functions are also used by the site's /api/search endpoint (worker/index.js).

/* ---------------- text ---------------- */

// Includes conversational filler ("is there a skill that could help me…", "please find me…"): those words aren't the
// task, and left in they count against query coverage and push the best match down.
const STOP = new Set(("a an the and or for to of in on with my me i we you is are be can that this it want need help some any skill skills agent ai tool tools something do make using use way how what which from into like good best new get also just " +
  "please could would should will there here am was were been our your us they them its let lets find looking look know anything someone does did has have im id ive thanks hi hey ok really able").split(" "));
// Small synonym map so "e2e" finds "playwright", "slides" finds "pptx", etc.
const SYN = {
  test: ["testing", "tdd", "jest", "vitest", "pytest", "playwright", "e2e", "qa"], e2e: ["playwright", "cypress", "testing"],
  pdf: ["document", "docx", "ocr"], slides: ["pptx", "presentation", "deck"], deck: ["pptx", "slides"], excel: ["xlsx", "spreadsheet", "csv"],
  spreadsheet: ["xlsx", "excel", "csv"], deploy: ["devops", "ci", "cloud", "docker", "kubernetes"], docker: ["container", "devops"],
  security: ["pentest", "audit", "vulnerability", "secure"], seo: ["marketing", "content"], ui: ["design", "frontend", "css", "ux"],
  design: ["ui", "ux", "figma", "frontend"], frontend: ["react", "ui", "css", "nextjs"], review: ["code-review", "lint", "quality"],
  memory: ["context", "knowledge", "notes"], research: ["paper", "arxiv", "science", "search"], video: ["ffmpeg", "animation", "remotion"],
  diagram: ["mermaid", "architecture", "visualization"], db: ["database", "sql", "postgres"], database: ["sql", "postgres", "db"],
  write: ["writing", "copywriting", "docs"], docs: ["documentation", "markdown", "writing"], git: ["github", "commit", "pr"],
  scrape: ["crawler", "browser", "web"], browser: ["playwright", "puppeteer", "automation"], mobile: ["ios", "android", "swift", "kotlin"],
};
const KEEP = new Set(["css", "ios", "aws", "gas", "sass", "less", "postgres", "kubernetes", "jest", "vitest", "pytest", "news", "series", "analysis", "canvas"]);
export const stem = (w) => (w.length <= 3 || KEEP.has(w) ? w : w.replace(/(ings|ing|ers|er|ies|es|s|ed)$/, (m) => (m === "ies" ? "y" : "")) || w);
const split = (text) => String(text || "").toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length > 1 && !STOP.has(w));
export const tokenize = (text) => split(text).map(stem);

// Query → [{ term, weight, word }]: each word (stemmed) at full weight, its synonyms at 0.4.
export function parseQuery(q) {
  const words = [...new Set(split(q))];
  const terms = new Map();
  const add = (term, weight, word) => {
    const t = terms.get(term);
    if (!t || t.weight < weight) terms.set(term, { term, weight, word });
  };
  for (const w of words) {
    add(stem(w), 1, w);
    for (const s of SYN[w] || SYN[stem(w)] || []) for (const p of tokenize(s)) add(p, 0.4, w);
  }
  return { q: String(q).trim(), words, terms: [...terms.values()], latin: !/[^\x00-\u024f]/.test(q) };
}

/* ---------------- corpus ---------------- */

// BM25F over two inverted indexes: repos (name, topics, description) and skills (name, description). A skill's score
// adds half of its repo's, so repo-level text is counted without being copied into every skill.
const W_SKILL = { sn: 4, sd: 2 };
const W_REPO = { rn: 4, rt: 2.5, rd: 2 };
const K1 = 1.2, B = 0.75;
const LOCALE = /(^|\/)(i18n|locales?|translations?|[a-z]{2}[-_][A-Za-z]{2}|docs\/[a-z]{2})\//;
// Mostly non-Latin text: usually a translated copy, or not for an English-speaking user.
const nonLatin = (t) => (String(t || "").match(/[^\x00-\u024f\s]/g) || []).length / Math.max(1, String(t || "").replace(/\s/g, "").length) > 0.3;

function makeIndex(n, fieldsOf, weights) {
  const post = new Map(), lens = new Float32Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const tf = new Map();
    let len = 0;
    for (const [field, toks] of Object.entries(fieldsOf(i))) {
      const w = weights[field];
      len += toks.length * w;
      for (const t of toks) tf.set(t, (tf.get(t) || 0) + w);
    }
    lens[i] = len;
    total += len;
    for (const [t, v] of tf) {
      let p = post.get(t);
      if (!p) post.set(t, (p = [[], []]));
      p[0].push(i);
      p[1].push(v);
    }
  }
  // Typed arrays: about a fifth of the memory of plain arrays (matters in the 128 MB Worker).
  for (const [t, p] of post) post.set(t, [Int32Array.from(p[0]), Float32Array.from(p[1])]);
  return { post, lens, N: n, avg: total / Math.max(1, n) };
}

// search.json stores a repo's common skill-folder prefix once (skp): restore full paths, and number every skill.
function prepRows(rows) {
  for (const r of rows) if (r.skp && r.sk) { for (const k of r.sk) k[0] = r.skp + k[0]; delete r.skp; }
  let n = 0;
  for (const r of rows) n += r.sk?.length || 0;
  const sRow = new Int32Array(n), sIdx = new Int32Array(n);
  for (let ri = 0, j = 0; ri < rows.length; ri++) for (let k = 0; k < (rows[ri].sk?.length || 0); k++, j++) (sRow[j] = ri), (sIdx[j] = k);
  return { sRow, sIdx };
}
const finishCorpus = (rows, repoIx, skillIx, sRow, sIdx, votes) => ({
  rows, repoIx, skillIx, sRow, sIdx, votes,
  rowOf: new Map(rows.map((r, i) => [r, i])),
  byId: new Map(rows.map((r) => [r.id.toLowerCase(), r])),
});

// rows: data/search.json's rows; votes: { "owner/repo": { votes } }.
export function buildCorpus(rows, votes = {}) {
  const { sRow, sIdx } = prepRows(rows);
  const repoIx = makeIndex(rows.length, (i) => ({ rn: tokenize(rows[i].n), rt: (rows[i].t || []).flatMap(tokenize), rd: tokenize(rows[i].d) }), W_REPO);
  const skillIx = makeIndex(sRow.length, (j) => {
    const k = rows[sRow[j]].sk[sIdx[j]];
    return { sn: tokenize(skName(k) + " " + k[0].split("/").pop()), sd: tokenize(k[2]) };
  }, W_SKILL);
  return finishCorpus(rows, repoIx, skillIx, sRow, sIdx, votes);
}

/* ---------------- prebuilt index (data/search-index.bin) ---------------- */
// Building the index costs about a second of CPU, too much for a cold Worker (error 1102). scripts/build-search.mjs
// packs it next to search.json, and corpusFromPack only finds where each term's postings start: a term is decoded the
// first time a query uses it. Layout: "SMIX", u32 header length, JSON header { v, stamp, rows, skills, ix: [{ N, avg,
// terms }] }, then per index: N doc lengths, and per term the byte length of its postings, then its doc count, the doc
// ids as deltas and the term frequencies. Every number is an unsigned varint; lengths and frequencies are sums of field
// weights (multiples of ½), stored doubled.
const PACK_V = 1;
const putVarint = (out, x) => { while (x > 127) out.push((x & 127) | 128), (x = Math.floor(x / 128)); out.push(x); };
export function packCorpus(corpus, stamp) {
  const out = [];
  const put = (x) => putVarint(out, x);
  const half = (x) => { const h = Math.round(x * 2); if (Math.abs(h - x * 2) > 1e-6) throw new Error(`not a multiple of ½: ${x}`); return h; };
  const ix = [corpus.repoIx, corpus.skillIx].map((x) => {
    const terms = [...x.post.keys()].sort();
    for (let i = 0; i < x.N; i++) put(half(x.lens[i]));
    for (const t of terms) {
      const [ids, tf] = x.post.get(t);
      const p = [];
      putVarint(p, ids.length);
      for (let j = 0, prev = 0; j < ids.length; prev = ids[j++]) putVarint(p, ids[j] - prev);
      for (let j = 0; j < tf.length; j++) putVarint(p, half(tf[j]));
      put(p.length);
      for (const b of p) out.push(b);
    }
    return { N: x.N, avg: x.avg, terms };
  });
  const head = new TextEncoder().encode(JSON.stringify({ v: PACK_V, stamp, rows: corpus.rows.length, skills: corpus.sRow.length, ix }));
  const buf = new Uint8Array(8 + head.length + out.length);
  buf.set([83, 77, 73, 88]); // SMIX
  new DataView(buf.buffer).setUint32(4, head.length, true);
  buf.set(head, 8);
  buf.set(out, 8 + head.length);
  return buf;
}

// The corpus from search.json's rows plus a packed index, or null if the pack doesn't belong to these rows (a different
// stamp, version or size): build it with buildCorpus then.
export function corpusFromPack(rows, bytes, stamp, votes = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.length < 8 || String.fromCharCode(...buf.subarray(0, 4)) !== "SMIX") return null;
  const hl = new DataView(buf.buffer, buf.byteOffset).getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + hl)));
  if (head.v !== PACK_V || head.stamp !== stamp || head.rows !== rows.length) return null;
  const { sRow, sIdx } = prepRows(rows);
  if (head.skills !== sRow.length) return null;
  let pos = 8 + hl;
  const get = () => {
    let x = 0, mul = 1, b;
    do { b = buf[pos++]; x += (b & 127) * mul; mul *= 128; } while (b & 128);
    return x;
  };
  const decode = (at) => {
    pos = at;
    const n = get(), ids = new Int32Array(n), tf = new Float32Array(n);
    for (let j = 0, prev = 0; j < n; j++) ids[j] = prev += get();
    for (let j = 0; j < n; j++) tf[j] = get() / 2;
    return [ids, tf];
  };
  const [repoIx, skillIx] = head.ix.map(({ N, avg, terms }) => {
    const lens = new Float32Array(N);
    for (let i = 0; i < N; i++) lens[i] = get() / 2;
    const at = new Map();
    for (const t of terms) {
      const len = get();
      at.set(t, pos);
      pos += len;
    }
    const done = new Map();
    // Only get() is used on a posting list map (bm25).
    const post = { get: (t) => done.get(t) ?? (at.has(t) ? (done.set(t, decode(at.get(t))), done.get(t)) : undefined), get size() { return at.size; } };
    return { post, lens, N, avg };
  });
  const end = pos;
  if (end !== buf.length) return null;
  return finishCorpus(rows, repoIx, skillIx, sRow, sIdx, votes);
}

function bm25(ix, pq, keep = null) {
  const out = new Map();
  for (const { term, weight, word } of pq.terms) {
    const p = ix.post.get(term);
    if (!p) continue;
    const idf = Math.log(1 + (ix.N - p[0].length + 0.5) / (p[0].length + 0.5));
    for (let j = 0; j < p[0].length; j++) {
      const i = p[0][j];
      if (keep && !keep(i)) continue;
      const tf = p[1][j];
      let o = out.get(i);
      if (!o) out.set(i, (o = { s: 0, hits: new Map() }));
      o.s += (weight * idf * (tf * (K1 + 1))) / (tf + K1 * (1 - B + (B * ix.lens[i]) / ix.avg));
      o.hits.set(word, Math.max(o.hits.get(word) || 0, weight === 1 ? 1 : 0.5)); // a synonym counts half
    }
  }
  return out;
}

// Scores every matching skill (and repos with no matching skill) for one phrasing.
// Returns [{ d: { row, skill }, s, coverage, hits }]; skill is -1 for a repo-level match. onlyRow limits it to one repo.
function scoreQuery(corpus, pq, onlyRow = null) {
  const { rows, sRow, sIdx } = corpus;
  const ri0 = onlyRow ? corpus.rowOf.get(onlyRow) : null;
  const rs = bm25(corpus.repoIx, pq, onlyRow ? (i) => i === ri0 : null);
  const ss = bm25(corpus.skillIx, pq, onlyRow ? (j) => sRow[j] === ri0 : null);
  const phrase = pq.words.length > 1 ? pq.words.join(" ") : null;
  const whole = pq.words.map(stem).join(" ");
  const out = [];
  const finish = (r, k, raw, hits) => {
    const coverage = [...hits.values()].reduce((a, b) => a + b, 0) / Math.max(1, pq.words.length);
    let s = raw * (0.35 + 0.65 * coverage); // reward covering more of the query
    if (phrase && ((k ? k[2] + " " : "") + r.d).toLowerCase().includes(phrase)) s *= 1.25;
    // Named exactly after one query word ("pptx") or the whole query.
    const name = tokenize(k ? skName(k) : r.n).join(" ");
    if (name === whole || pq.terms.some((t) => t.weight === 1 && name === t.term)) s *= 1.3;
    else {
      // Partly named after the query ("terraform-skill" for "writing terraform"): boost by the share of the name's words
      // that are query words, so a name that is mostly the task beats one that merely mentions it.
      const nw = new Set(name.split(" ").filter(Boolean));
      const full = new Set(pq.words.map(stem));
      const inName = [...nw].filter((w) => full.has(w)).length;
      if (inName) s *= 1 + 0.2 * (inName / nw.size);
    }
    if (pq.latin && (nonLatin(k ? k[2] || r.d : r.d) || (k && LOCALE.test(k[0])))) s *= 0.6;
    return { s, coverage, hits: [...hits.keys()] };
  };
  const withSkill = new Set();
  for (const [j, o] of ss) {
    const ri = sRow[j], r = rows[ri], k = r.sk[sIdx[j]];
    const rep = rs.get(ri);
    const hits = new Map(o.hits);
    if (rep) for (const [w, v] of rep.hits) hits.set(w, Math.max(hits.get(w) || 0, v));
    withSkill.add(ri);
    out.push({ d: { row: r, skill: sIdx[j] }, ...finish(r, k, o.s + 0.5 * (rep?.s || 0), hits) });
  }
  for (const [ri, o] of rs) {
    if (withSkill.has(ri)) continue;
    const r = rows[ri];
    const one = r.sk?.length === 1;
    // A repo with indexed skills that matched only on repo text gets the same half weight a skill would add.
    out.push({ d: { row: r, skill: one ? 0 : -1 }, ...finish(r, one ? r.sk[0] : null, o.s * (r.sk?.length ? 0.5 : 1), o.hits) });
  }
  return out;
}

/* ---------------- ranking ---------------- */

const skName = (k) => k[1] || k[0].split("/").pop() || "(root)";
// Clean skills come first; anything else is shown with a warning, and 🚨 suspicious ones only on request.
const SEC = { pass: 1, warn: 0.5, error: 0.5, hosted: 0.55, pending: 0.55, fail: 0.2 };

// What the agent must tell the user before using a skill that isn't clean (null when it's clean).
export function warningFor(r, skillPath = null) {
  const inSkill = (r.f || []).filter((f) => !skillPath || f[1].startsWith(`${skillPath}/`));
  const first = inSkill[0] || (r.f || [])[0];
  const where = first ? ` (e.g. ${first[0]} in ${first[1]}:${first[2]})` : "";
  switch (r.sec) {
    case "pass": return null;
    case "warn": return r.ai === "suspicious"
      ? `An AI review couldn't rule out harm in this commit${where}. Warn the user and get their OK before using it.`
      : `${r.f?.length || "Some"} medium scan finding${r.f?.length === 1 ? "" : "s"}${where}${skillPath && !inSkill.length ? ", none in this skill's folder" : ""}. Show the user and get their OK first.`;
    case "pending": return "Not security-validated yet. Tell the user it hasn't been scanned before using it.";
    case "error": return "The security scan couldn't run on this repo. Tell the user it's unverified before using it.";
    case "hosted": return "Hosted on ClawHub and not scanned by Skills Market. Tell the user before using it.";
    case "fail": return `SUSPICIOUS: high-severity patterns${where}${r.ai === "malicious" ? ", and an AI review judged it malicious" : ""}. Shown only because suspicious results were turned on. Warn the user plainly and get an explicit yes before reading further or using it.`;
    default: return "Unknown security status. Tell the user before using it.";
  }
}
const origin = (r) => r.o || "github";
// Popularity on each origin's own scale: stars, or weekly downloads for npm (ClawHub's feed has no count).
const pop = (r) => (origin(r) === "npm" ? (r.dl || 0) / 10 : r.st || 0);
// Each usage vote counts as ¼ star and is summed with popularity into one rating. Interim weighting while votes are few:
// revisit it once a lot of votes come in. Keep it in step with VOTE_STARS in assets/app.js.
export const VOTE_STARS = 0.25;
export const fitsAi = (r, ai) => !ai || r.au === "universal" || (r.tg || []).includes(ai);

// queries: one string, or several phrasings (array, or a string split on ; or |). Returns ranked repos, each with its
// best-matching skill. opts: { ai, limit, minStars, includeSuspicious }.
export function search(corpus, queries, opts = {}) {
  const list = (Array.isArray(queries) ? queries : String(queries).split(/[;|]/)).map((q) => q.trim()).filter(Boolean);
  const ai = normalizeAi(opts.ai);
  const repos = new Map();
  const hidden = new Set();
  const showSuspicious = opts.includeSuspicious || opts.includeUnsafe;
  for (const q of list) {
    const pq = parseQuery(q);
    if (!pq.words.length) continue;
    // Best doc per repo for this phrasing, plus how many of the repo's skills matched.
    const per = new Map();
    for (const h of scoreQuery(corpus, pq)) {
      const id = h.d.row.id;
      const cur = per.get(id);
      if (!cur) per.set(id, { best: h, others: [] });
      else if (h.s > cur.best.s) cur.others.push(cur.best), (cur.best = h);
      else cur.others.push(h);
    }
    for (const [id, { best, others }] of per) {
      const r = best.d.row;
      if (opts.minStars && (r.st || 0) < opts.minStars) continue;
      if (r.sec === "fail" && !showSuspicious) { hidden.add(id); continue; }
      let score = best.s * (1 + 0.05 * Math.min(3, others.length));
      const v = corpus.votes[id.toLowerCase()]?.votes || 0;
      score *= 1 + Math.log10(pop(r) + v * VOTE_STARS + 1) / 8; // rating (popularity + votes) as a tie-breaker, not the main signal
      score *= SEC[r.sec] ?? 0.95;
      if (!fitsAi(r, ai)) score *= 0.35;
      const prev = repos.get(id);
      if (!prev || score > prev.score) {
        const more = others.filter((o) => o.d.skill >= 0).sort((a, b) => b.s - a.s).map((o) => o.d.skill);
        repos.set(id, { row: r, score, skill: best.d.skill, more, coverage: best.coverage, query: pq.q,
          hits: [...new Set([...(prev?.hits || []), ...best.hits])], votes: v });
      } else prev.hits = [...new Set([...prev.hits, ...best.hits])];
    }
  }
  const ranked = [...repos.values()].sort((a, b) => b.score - a.score);
  const top = ranked.slice(0, opts.limit || 5);
  return { queries: list, ai, total: ranked.length, top, confidence: confidence(ranked), hiddenSuspicious: hidden.size };
}

// How sure the ranking is, so the agent knows whether to search again or vet more than one candidate.
function confidence(ranked) {
  if (!ranked.length) return { level: "none", hint: "No matches. Try broader words or another phrasing." };
  const [a, b] = ranked;
  const ratio = b ? a.score / b.score : Infinity;
  if (a.coverage < 0.5) return { level: "weak", ratio, hint: "Weak match: few query words found. Try one other phrasing before vetting." };
  if (ratio >= 1.5 && a.coverage >= 0.99) return { level: "clear", ratio, hint: "Clear pick: vet #1; no need to search again." };
  return { level: "close", ratio, hint: "Close race: vet the top 2–3 by their description; read only your pick's SKILL.md in full." };
}

export function normalizeAi(ai) {
  return String(ai || "").toLowerCase().replace(/-code$|-cli$/, "").replace(/^openai$/, "codex").replace(/^github-copilot$/, "copilot");
}

/* ---------------- output ---------------- */

const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
export const commitOf = (r) => r.skc || r.cm || null;
export function repoUrl(r) {
  if (r.u) return r.u;
  const o = origin(r);
  if (o === "npm") return `https://www.npmjs.com/package/${r.id.slice(4)}`;
  if (o === "gitlab") return `https://gitlab.com/${r.id.slice(7)}`;
  return `https://github.com/${r.id}`;
}
// A pinned URL to fetch one file of the repo at the vetted commit (or npm version) without cloning.
export function fileUrl(r, path) {
  const ref = commitOf(r) || r.br || "HEAD";
  const o = origin(r);
  if (o === "npm") return `https://cdn.jsdelivr.net/npm/${r.id.slice(4)}@${r.cm || r.ver || "latest"}/${enc(path)}`;
  if (o === "gitlab") return `https://gitlab.com/api/v4/projects/${encodeURIComponent(r.id.slice(7))}/repository/files/${encodeURIComponent(path)}/raw?ref=${ref}`;
  if (o === "clawhub") return null;
  return `https://raw.githubusercontent.com/${r.id}/${ref}/${enc(path)}`;
}
const skillFile = (k) => (k[0] ? `${k[0]}/` : "") + (k[6] || "SKILL.md");
const skillObj = (r, k) => k && { path: k[0], name: skName(k), description: k[2] || null, tokens: k[3] || null, files: k[4], scripts: !!k[5], url: fileUrl(r, skillFile(k)) };

const BADGE = { pass: "✅ clean", warn: "⚠️ review", fail: "🚨 suspicious", error: "❔ scan failed", pending: "⏳ not validated", hosted: "🦞 not scanned here (ClawHub)" };
const madeFor = (r) => (r.au === "universal" ? "any agent" : r.au === "specific" ? (r.tg || []).join(" + ") : "unspecified");
const kfmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
const popLabel = (r) => origin(r) === "npm" ? `⬇ ${kfmt(r.dl || 0)}/wk npm` : origin(r) === "clawhub" ? `ClawHub${r.vp ? " verified" : ""}` : `⭐ ${kfmt(r.st || 0)}${origin(r) === "gitlab" ? " GitLab" : ""}`;
const secLabel = (r) => `${BADGE[r.sec] || r.sec}${r.va ? ` ${r.va}` : ""}${r.ai ? ` · AI-reviewed ${r.ai}` : ""}`;
const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s || "");
const tok = (k) => (k[3] ? `~${kfmt(k[3])} tok` : "");

export function toJson(res) {
  return res.top.map(({ row: r, score, skill, more, hits, votes }) => ({
    id: r.id, origin: origin(r), url: repoUrl(r), description: r.d, stars: r.st || 0, downloads: r.dl ?? null, votes,
    also: r.also || [], made_for: madeFor(r), category: r.c || null, pushed: r.p || null,
    security: r.sec, validated_at: r.va || null, ai_review: r.ai || null, commit: commitOf(r),
    findings: (r.f || []).map(([rule, file, line, sev]) => ({ rule, file, line, severity: sev === "h" ? "high" : "medium" })),
    skill: skill >= 0 ? skillObj(r, r.sk[skill]) : null,
    other_matching_skills: more.slice(0, 5).map((i) => ({ path: r.sk[i][0], name: skName(r.sk[i]) })),
    skills_in_repo: r.skn || r.sk?.length || 0,
    warning: warningFor(r, skill >= 0 ? r.sk[skill][0] : null),
    matched: hits, score: Math.round(score * 10) / 10,
  }));
}

export function toText(res) {
  const out = [];
  const head = `Skill Scout: ${res.top.length} of ${res.total} repos for ${res.queries.map((q) => `“${q}”`).join(" / ")}${res.ai ? ` (fits ${res.ai})` : ""}`;
  const hiddenNote = res.hiddenSuspicious ? `${res.hiddenSuspicious} 🚨 suspicious repo${res.hiddenSuspicious > 1 ? "s" : ""} hidden (only show them if the user asks: --include-suspicious).` : "";
  out.push(head + (hiddenNote ? `\n${hiddenNote}` : ""), `${res.confidence.hint}${res.confidence.ratio && isFinite(res.confidence.ratio) ? ` (#1 scores ${res.confidence.ratio.toFixed(1)}× #2)` : ""}`, "");
  res.top.forEach(({ row: r, skill, more, votes }, i) => {
    out.push(`${i + 1}. ${r.id}  ${popLabel(r)}${votes ? ` · 🗳 ${votes}` : ""} · ${madeFor(r)} · ${secLabel(r)}`);
    if (skill >= 0) {
      const k = r.sk[skill];
      const total = r.skn || r.sk.length;
      const extra = [tok(k), k[5] ? "has scripts" : "", more.length ? `+${more.length} more matching` : "", total > 1 ? `${total} skills in repo` : ""].filter(Boolean).join(", ");
      out.push(`   → ${k[0] || "(root)"}${k[1] ? `  ${k[1]}` : ""}${extra ? ` (${extra})` : ""}`);
      out.push(`   ${clip(k[2] || r.d, 110)}`);
    } else out.push(`   ${clip(r.d, 110)}`);
    const warn = warningFor(r, skill >= 0 ? r.sk[skill][0] : null);
    if (warn) out.push(`   ${r.sec === "fail" ? "🚨" : "⚠️"} Before using: ${warn}`);
  });
  if (res.top.length) out.push("", "Next: scout.mjs --detail <id>:<path> gives that skill's files and pinned URLs. Read only the SKILL.md you pick.");
  else out.push("Browse https://skills.pedrovicente.pt");
  return out.join("\n");
}

/* ---------------- detail ---------------- */

// One repo (all its skills) or one skill (its files and pinned URLs). `spec` is "id" or "id:path".
// `get` is a fetch function, used to list the skill's files at the pinned commit.
export async function detail(corpus, spec, get = globalThis.fetch, query = "", limit = 40) {
  const m = /^((?:npm|gitlab|clawhub):[^:]+|[^:]+)(?::(.*))?$/.exec(String(spec || "").trim());
  const r = m && corpus.byId.get(m[1].toLowerCase());
  if (!r) return { error: `not in the catalog: ${spec}` };
  const base = {
    id: r.id, origin: origin(r), url: repoUrl(r), description: r.d, made_for: madeFor(r), stars: r.st || 0, downloads: r.dl ?? null,
    pushed: r.p || null, security: r.sec, validated_at: r.va || null, ai_review: r.ai || null, commit: commitOf(r),
    findings: (r.f || []).map(([rule, file, line, sev]) => ({ rule, file, line, severity: sev === "h" ? "high" : "medium" })),
    findings_total: (r.f || []).length,
    warning: warningFor(r, m[2] != null ? m[2].replace(/^\/+|\/+$/g, "").replace(/\/?SKILL\.md$/i, "") : null),
    file_url: origin(r) === "clawhub" ? null : fileUrl(r, "PATH").replace("PATH", "<path>"),
  };
  const sk = r.sk || [];
  let path = m[2] != null ? m[2].replace(/^\/+|\/+$/g, "").replace(/\/?SKILL\.md$/i, "") : null;
  if (path == null && sk.length === 1) path = sk[0][0];
  if (path == null) {
    const LIST = Math.max(1, Math.min(300, limit || 40));
    if (query && sk.length > 1) {
      // Rank this repo's skills against the query instead of listing them all.
      const pq = parseQuery(query);
      const hits = scoreQuery(corpus, pq, r).filter((h) => h.d.skill >= 0).sort((a, b) => b.s - a.s).slice(0, LIST);
      return { ...base, skills_total: r.skn || sk.length, query, skills: hits.map(({ d }) => sk[d.skill]).map((k) => ({ path: k[0], name: skName(k), description: k[2] || null, tokens: k[3] || null, scripts: !!k[5] })) };
    }
    return { ...base, skills_total: r.skn || sk.length, skills: sk.slice(0, LIST).map((k) => ({ path: k[0], name: skName(k), description: k[2] || null, tokens: k[3] || null, scripts: !!k[5] })) };
  }
  const k = sk.find((x) => x[0].toLowerCase() === path.toLowerCase());
  if (!k && sk.length) return { ...base, error: `no skill at "${path}". Skills: ${sk.slice(0, 20).map((x) => x[0] || "(root)").join(", ")}` };
  const skill = k ? skillObj(r, k) : { path, url: fileUrl(r, (path ? `${path}/` : "") + "SKILL.md") };
  skill.findings = base.findings.filter((f) => !path || f.file.startsWith(`${path}/`));
  // List the skill's files at the pinned commit (jsDelivr for GitHub and npm, the API for GitLab).
  try {
    const files = await listFiles(r, get);
    const prefix = path ? `${path}/` : "";
    const nested = sk.map((x) => x[0]).filter((p) => p !== path && p.startsWith(prefix));
    skill.file_list = files.filter((f) => f.path.startsWith(prefix) && !nested.some((n) => f.path.startsWith(`${n}/`)))
      .slice(0, 300).map((f) => ({ path: f.path, size: f.size }));
  } catch (e) {
    skill.file_list_error = e.message;
  }
  if (!commitOf(r)) skill.warning = "Not validated yet: these URLs follow the default branch, not a vetted commit.";
  return { ...base, skill };
}

async function listFiles(r, get) {
  const o = origin(r);
  const ref = commitOf(r);
  if (!ref) throw new Error("no pinned commit");
  if (o === "clawhub") throw new Error("hosted on ClawHub");
  if (o === "gitlab") {
    const files = [];
    for (let page = 1; page <= 10; page++) {
      const res = await get(`https://gitlab.com/api/v4/projects/${encodeURIComponent(r.id.slice(7))}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${ref}`);
      if (!res.ok) throw new Error(`gitlab ${res.status}`);
      for (const f of await res.json()) if (f.type === "blob") files.push({ path: f.path, size: null });
      if (!res.headers.get("x-next-page")) break;
    }
    return files;
  }
  const pkg = o === "npm" ? `npm/${r.id.slice(4)}` : `gh/${r.id}`;
  const res = await get(`https://data.jsdelivr.com/v1/packages/${pkg}@${ref}?structure=flat`);
  if (!res.ok) throw new Error(`jsdelivr ${res.status}`);
  return ((await res.json()).files || []).map((f) => ({ path: f.name.replace(/^\//, ""), size: f.size }));
}

const bytes = (n) => (n == null ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} kB` : `${n} B`);
// Lists files one per line, but folds a folder with many files (schemas, assets…) into one line.
function groupFiles(files) {
  const dirs = new Map();
  for (const f of files) {
    const parts = f.path.split("/");
    const key = parts.length > 2 ? parts.slice(0, 2).join("/") + "/" : parts.length > 1 ? parts[0] + "/" : "";
    (dirs.get(key) || dirs.set(key, []).get(key)).push(f);
  }
  const out = [];
  for (const [dir, list] of [...dirs].sort(([a], [b]) => a.localeCompare(b))) {
    if (!dir || list.length <= 6) for (const f of list) out.push(`- ${f.path}${f.size != null ? ` (${bytes(f.size)})` : ""}`);
    else out.push(`- ${dir} (${list.length} files${list.every((f) => f.size != null) ? `, ${bytes(list.reduce((a, f) => a + f.size, 0))}` : ""})`);
  }
  return out;
}

export function detailText(d) {
  if (d.error && !d.id) return d.error;
  const out = [`${d.id}  ${d.url}`, `${d.description || ""}`, `made for ${d.made_for} · ${BADGE[d.security] || d.security}${d.validated_at ? ` ${d.validated_at}` : ""}${d.ai_review ? ` · AI-reviewed ${d.ai_review}` : ""} · commit ${d.commit || "none"}`];
  if (d.warning) out.push(`${d.security === "fail" ? "🚨" : "⚠️"} Before using: ${d.warning}`);
  if (d.error) return [...out, "", d.error].join("\n");
  if (d.skills) {
    const listed = d.query ? `${d.skills.length} matching “${d.query}”` : d.skills_total > d.skills.length ? `first ${d.skills.length} listed` : "";
    out.push("", `${d.skills_total} skill${d.skills_total === 1 ? "" : "s"}${listed ? ` (${listed})` : ""}:`);
    for (const k of d.skills) out.push(`- ${k.path || "(root)"}  ${k.name}${k.tokens ? ` ~${kfmt(k.tokens)} tok` : ""}${k.scripts ? ", scripts" : ""}: ${clip(k.description, 90)}`);
    if (!d.skills.length) out.push("(not indexed yet: list the repo's SKILL.md files yourself)");
    if (!d.query && d.skills_total > d.skills.length) out.push("", `Add words to rank them: scout.mjs --detail ${d.id} "what you need"`);
    out.push("", "Then: scout.mjs --detail <id>:<path> for one skill's files.");
    return out.join("\n");
  }
  const s = d.skill;
  out.push("", `Skill: ${s.path || "(root)"}${s.name ? `  ${s.name}` : ""}${s.tokens ? `  ~${kfmt(s.tokens)} tokens` : ""}`);
  if (s.description) out.push(s.description);
  out.push(`SKILL.md: ${s.url}`);
  if (s.warning) out.push(`⚠️ ${s.warning}`);
  for (const f of s.findings) out.push(`${f.severity === "high" ? "🚨" : "⚠️"} ${f.rule} in ${f.file}:${f.line}`);
  if (!s.findings.length && d.findings_total) out.push(`No scan findings in this skill's folder (${d.findings_total} elsewhere in the repo).`);
  if (d.ai_review === "clean") out.push("An AI review of this commit found the scan's findings benign: no need to re-read scripts for them.");
  if (s.file_list) {
    out.push("", `Files (${s.file_list.length}${s.file_list.length >= 300 ? "+" : ""}, paths relative to the skill folder):`);
    out.push(...groupFiles(s.file_list.map((f) => ({ ...f, path: s.path ? f.path.slice(s.path.length + 1) : f.path }))));
    if (d.file_url) out.push("", `Fetch any file: ${d.file_url}`);
  } else if (s.file_list_error) out.push(`(file list unavailable: ${s.file_list_error})`);
  return out.join("\n");
}

/* ---------------- CLI ---------------- */

// Old catalogs without data/search.json: build the same rows from skills.json + security.json.
function rowsFromLegacy(skills, security) {
  return skills.map((s) => {
    const r = security[s.id.toLowerCase()];
    const v = r?.ai_review?.verdict;
    const sec = s.origin === "clawhub" ? "hosted" : !r ? "pending" : v === "clean" ? "pass" : v === "suspicious" ? "warn" : v === "malicious" ? "fail" : r.status;
    return { id: s.id, n: s.name, d: s.description || "", t: s.topics, o: s.origin === "github" ? undefined : s.origin, st: s.stars, dl: s.downloads,
      au: s.audience, tg: s.targets, c: s.category, p: s.pushed_at?.slice(0, 10), u: s.origin && s.origin !== "github" ? s.url : undefined,
      sec, va: r?.validated_at?.slice(0, 10), cm: r?.commit, br: r?.branch, ai: v, f: r?.findings?.slice(0, 3).map((f) => [f.rule, f.file, f.line, f.severity === "high" ? "h" : "m"]) };
  });
}

async function main() {
  const { readFile, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const BASE = process.env.SKILLS_MARKET_URL || "https://skills.pedrovicente.pt";
  const CACHE = join(tmpdir(), "skill-scout-cache-v2.json");
  const TTL = 6 * 3600 * 1000;
  const args = process.argv.slice(2);
  const flag = (n) => args.includes(n);
  const val = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
  const valued = new Set(["--ai", "--limit", "--min-stars", "--detail"]);
  const query = args.filter((a, i) => !a.startsWith("--") && !valued.has(args[i - 1])).join(" ").trim();
  const spec = val("--detail", null);
  if (!query && !spec) {
    console.error('usage: scout.mjs "what you want to do[; another phrasing]" [--ai claude|codex|cursor|gemini|copilot|windsurf|cline|opencode] [--limit 5] [--json]\n       scout.mjs --detail owner/repo[:path/to/skill] [--json]');
    process.exit(2);
  }

  let data = null;
  if (!flag("--refresh")) {
    try {
      const c = JSON.parse(await readFile(CACHE, "utf8"));
      if (Date.now() - c.at < TTL && c.base === BASE) data = c;
    } catch {}
  }
  if (!data) {
    const getJson = (p) => fetch(`${BASE}${p}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [search, usage] = await Promise.all([getJson("/data/search.json"), getJson("/api/usage.json")]);
    let rows = search?.rows;
    if (!rows) {
      const [skills, security] = await Promise.all([getJson("/data/skills.json"), getJson("/data/security.json")]);
      if (!skills) throw new Error(`couldn't download the catalog from ${BASE}`);
      rows = rowsFromLegacy(skills.skills, security?.repos || {});
    }
    const votes = Object.fromEntries(Object.entries(usage?.skills || {}).map(([k, v]) => [k.toLowerCase(), { votes: v.votes }]));
    data = { at: Date.now(), base: BASE, rows, votes };
    await writeFile(CACHE, JSON.stringify(data)).catch(() => {});
  }
  const corpus = buildCorpus(data.rows, data.votes);

  if (spec) {
    const d = await detail(corpus, spec, globalThis.fetch, query);
    console.log(flag("--json") ? JSON.stringify(d, null, 2) : detailText(d));
    if (d.error && !d.id) process.exit(1);
    return;
  }
  const res = search(corpus, query, { ai: val("--ai", ""), limit: Number(val("--limit", 5)), minStars: Number(val("--min-stars", 0)), includeSuspicious: flag("--include-suspicious") || flag("--include-unsafe") });
  console.log(flag("--json") ? JSON.stringify({ confidence: res.confidence, total: res.total, results: toJson(res) }, null, 2) : toText(res));
}

const isCli = globalThis.process?.release?.name === "node" && /scout(\.mjs)?$/.test(globalThis.process.argv?.[1] || "");
if (isCli) main().catch((e) => (console.error(e.message || e), process.exit(1)));
