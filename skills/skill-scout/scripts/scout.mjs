#!/usr/bin/env node
// Skill Scout search: ranks the Skills Market catalog against what the user wants to do.
//   node scout.mjs "write playwright e2e tests" [--ai claude] [--limit 8] [--min-stars 50] [--json] [--include-unsafe] [--refresh]
// No dependencies (Node 18+). Downloads the catalog and security data once and caches them for 6 hours.
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.env.SKILLS_MARKET_URL || "https://skills.pedrovicente.pt";
const CACHE = join(tmpdir(), "skill-scout-cache.json");
const TTL = 6 * 3600 * 1000;

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const valued = new Set(["--ai", "--limit", "--min-stars"]);
const query = args.filter((a, i) => !a.startsWith("--") && !valued.has(args[i - 1])).join(" ").trim();
const ai = (val("--ai", "") || "").toLowerCase().replace(/-code$|-cli$/, "").replace(/^openai$/, "codex").replace(/^github-copilot$/, "copilot");
const limit = Number(val("--limit", 8));
const minStars = Number(val("--min-stars", 0));

if (!query) {
  console.error('usage: scout.mjs "what you want to do" [--ai claude|codex|cursor|gemini|copilot|windsurf|cline|opencode] [--limit 8] [--json]');
  process.exit(2);
}

async function load() {
  if (!flag("--refresh")) {
    try {
      const c = JSON.parse(await readFile(CACHE, "utf8"));
      if (Date.now() - c.at < TTL) return c;
    } catch {}
  }
  const [skills, security] = await Promise.all([
    fetch(`${BASE}/data/skills.json`).then((r) => r.json()),
    fetch(`${BASE}/data/security.json`).then((r) => (r.ok ? r.json() : { repos: {} })).catch(() => ({ repos: {} })),
  ]);
  const c = { at: Date.now(), skills: skills.skills, security: security.repos || {} };
  await writeFile(CACHE, JSON.stringify(c)).catch(() => {});
  return c;
}

const STOP = new Set("a an the and or for to of in on with my me i we you is are be can that this it want need help some any skill skills agent ai tool tools something do make using use way how what which from into like good best new get also just".split(" "));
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
const stem = (w) => w.replace(/(ings|ing|ers|er|ies|es|s|ed)$/, (m) => (m === "ies" ? "y" : "")) || w;
const words = query.toLowerCase().split(/[^a-z0-9+#.-]+/).filter((w) => w.length > 1 && !STOP.has(w));
const terms = new Map(); // term → weight
for (const w of words) {
  terms.set(w, 1);
  if (stem(w).length > 2) terms.set(stem(w), Math.max(terms.get(stem(w)) || 0, 0.9));
  for (const s of SYN[w] || SYN[stem(w)] || []) if (!terms.has(s)) terms.set(s, 0.45);
}

const { skills, security } = await load();
const SEC = { pass: 1, warn: 0.85, error: 0.9, fail: 0, hosted: 0.85 };
const origin = (s) => s.origin || "github";
// Popularity on each origin's own scale: stars, or weekly downloads for npm (ClawHub's feed has no count).
const pop = (s) => (origin(s) === "npm" ? (s.downloads || 0) / 10 : s.stars || 0);
const popLabel = (s) => origin(s) === "npm" ? `⬇ ${(s.downloads || 0).toLocaleString()}/wk on npm`
  : origin(s) === "clawhub" ? `ClawHub${s.verified ? " verified publisher" : ""}`
  : `⭐ ${s.stars.toLocaleString()}${origin(s) === "gitlab" ? " on GitLab" : ""}`;
const effective = (s) => {
  if (origin(s) === "clawhub") return { status: "hosted" };
  const r = security[s.id.toLowerCase()];
  if (!r) return { status: "pending", r };
  const v = r.ai_review?.verdict;
  return { status: v === "clean" ? "pass" : v === "suspicious" ? "warn" : v === "malicious" ? "fail" : r.status, r };
};

const results = [];
for (const s of skills) {
  if (minStars && (s.stars || 0) < minStars) continue;
  const name = s.name.toLowerCase(), desc = (s.description || "").toLowerCase(), topics = (s.topics || []).map((t) => t.toLowerCase());
  let score = 0;
  const hits = [];
  for (const [t, w] of terms) {
    let h = 0;
    if (name.includes(t)) h += 6;
    if (topics.includes(t)) h += 5;
    else if (topics.some((x) => x.includes(t))) h += 2.5;
    if (new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(desc)) h += 3;
    if (h) (score += h * w), hits.push(t);
  }
  if (!score) continue;
  if (words.length > 1 && desc.includes(words.join(" "))) score += 8;
  score *= 0.4 + Math.min(1, hits.length / Math.max(1, words.length)) * 0.6; // reward covering more of the query
  score *= 1 + Math.log10(pop(s) + 1) / 4; // popularity as a tie-breaker, not the main signal
  const sec = effective(s);
  if (sec.status === "fail" && !flag("--include-unsafe")) continue;
  score *= SEC[sec.status] ?? 0.95;
  if (ai) {
    const fits = s.audience === "universal" || (s.targets || []).includes(ai);
    if (!fits) score *= 0.35;
  }
  results.push({ s, score, hits, sec });
}
results.sort((a, b) => b.score - a.score);
const top = results.slice(0, limit);

const BADGE = { pass: "✅ clean", warn: "⚠\uFE0F review", fail: "🚨 suspicious", error: "❔ scan failed", pending: "⏳ not validated", hosted: "🦞 not scanned here (ClawHub-hosted)" };
const madeFor = (s) => (s.audience === "universal" ? "any agent" : s.audience === "specific" ? s.targets.join(" + ") : "unspecified");

if (flag("--json")) {
  console.log(JSON.stringify(top.map(({ s, score, hits, sec }) => ({
    id: s.id, origin: origin(s), url: s.url, description: s.description, stars: s.stars, downloads: s.downloads ?? null,
    also: s.also || [], made_for: madeFor(s), category: s.category,
    security: sec.status, validated_at: sec.r?.validated_at || null, commit: sec.r?.commit || null,
    findings: (sec.r?.findings || []).slice(0, 5), matched: hits, score: Math.round(score * 10) / 10,
  })), null, 2));
} else {
  console.log(`Skill Scout: ${top.length} of ${results.length} matches for “${query}”${ai ? ` (fits ${ai})` : ""}\n`);
  top.forEach(({ s, hits, sec }, i) => {
    const date = sec.r?.validated_at ? ` on ${sec.r.validated_at.slice(0, 10)}` : "";
    console.log(`${i + 1}. ${s.id}  ${popLabel(s)} · ${madeFor(s)} · ${BADGE[sec.status]}${date}`);
    console.log(`   ${s.description.slice(0, 160)}`);
    console.log(`   ${s.url}   matched: ${hits.join(", ")}`);
    if (sec.status === "warn") for (const f of (sec.r?.findings || []).slice(0, 2)) console.log(`   ⚠\uFE0F ${f.rule} in ${f.file}:${f.line}`);
    console.log("");
  });
  if (!top.length) console.log("No matches. Try broader words, or browse https://skills.pedrovicente.pt");
}
