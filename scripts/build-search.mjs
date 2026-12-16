#!/usr/bin/env node
// Builds data/search.json: one compact file with what a skill search needs, so Skill Scout and /api/search download
// one file instead of skills.json + security.json (~4 MB) and can rank individual skills, not just repos.
// Also writes data/search-index.bin, the search index prebuilt from it, so a cold Worker doesn't build it (error 1102).
//   node scripts/build-search.mjs
// Inputs: data/skills.json (catalog), data/security.json (scan results), data/skill-index.json (SKILL.md per skill).
// scan.mjs and the Discover workflow run this automatically.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildCorpus, packCorpus } from "../skills/skill-scout/scripts/scout.mjs";

const read = async (p, d) => JSON.parse(await readFile(p, "utf8").catch(() => JSON.stringify(d)));
const clip = (s, n) => {
  s = String(s || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
};

// The status the site shows: an AI review of the current commit overrides the static result.
export function effectiveStatus(s, r) {
  if ((s.origin || "github") === "clawhub") return "hosted";
  if (!r) return "pending";
  const v = r.ai_review?.verdict;
  return v === "clean" ? "pass" : v === "suspicious" ? "warn" : v === "malicious" ? "fail" : r.status;
}

const LOCALE = /(^|\/)(i18n|locales?|translations?|[a-z]{2}[-_][A-Za-z]{2}|docs\/[a-z]{2})\//;
// Big collections repeat skills: the same name + description under .agents/, .kiro/, .codex/…, and translated copies
// under docs/<lang>/. Keep one of each (the shortest path); the full list stays in data/skill-index.json.
export function compactSkills(skills) {
  const byKey = new Map();
  const names = new Set(skills.filter((k) => !LOCALE.test(k.path)).map((k) => k.name.toLowerCase()));
  for (const k of skills) {
    if (LOCALE.test(k.path) && names.has(k.name.toLowerCase())) continue;
    const key = `${k.name.toLowerCase()}\n${k.description || ""}`;
    const cur = byKey.get(key);
    if (!cur || k.path.length < cur.path.length) byKey.set(key, k);
  }
  const kept = new Set(byKey.values());
  return skills.filter((k) => kept.has(k));
}

// Longest common folder prefix ending in "/" (only for repos with several skills).
export function commonPrefix(paths) {
  if (paths.length < 2 || paths.some((x) => !x)) return "";
  const up = (p) => (p.length < 2 ? "" : p.slice(0, p.lastIndexOf("/", p.length - 2) + 1)); // "a/b/" → "a/" → ""
  let p = paths[0] + "/";
  for (const x of paths) while (p && !(x + "/").startsWith(p)) p = up(p);
  // Never swallow a whole path: every skill keeps at least its own folder name.
  while (p && paths.some((x) => x.length <= p.length - 1)) p = up(p);
  return p;
}

export async function buildSearch({ out = "data/search.json", pack = out.replace(/\.json$/, "-index.bin") } = {}) {
  const { skills } = await read("data/skills.json", { skills: [] });
  const security = (await read("data/security.json", { repos: {} })).repos || {};
  const index = (await read("data/skill-index.json", { repos: {} })).repos || {};
  let skillCount = 0;
  const rows = skills.map((s) => {
    const key = s.id.toLowerCase();
    const r = security[key];
    const ix = index[key];
    const origin = s.origin || "github";
    const row = {
      id: s.id,
      n: s.name,
      d: clip(s.description, 240),
      ...(s.topics?.length ? { t: s.topics.slice(0, 12) } : {}),
      ...(origin !== "github" ? { o: origin } : {}),
      ...(s.stars ? { st: s.stars } : {}),
      ...(s.downloads ? { dl: s.downloads } : {}),
      ...(s.verified ? { vp: 1 } : {}),
      au: s.audience || "unspecified",
      ...(s.targets?.length ? { tg: s.targets } : {}),
      ...(s.category ? { c: s.category } : {}),
      ...(s.pushed_at ? { p: s.pushed_at.slice(0, 10) } : {}),
      ...(origin !== "github" && s.url ? { u: s.url } : {}),
      ...(s.version ? { ver: s.version } : {}),
      ...(s.also?.length ? { also: s.also } : {}),
      sec: effectiveStatus(s, r),
    };
    if (r) {
      if (r.validated_at) row.va = r.validated_at.slice(0, 10);
      if (r.commit) row.cm = r.commit;
      if (r.branch) row.br = r.branch;
      if (r.ai_review?.verdict) row.ai = r.ai_review.verdict;
      if (r.findings?.length) row.f = r.findings.map((f) => [f.rule, f.file, f.line, f.severity === "high" ? "h" : "m"]);
    }
    if (ix?.skills?.length) {
      // [path, name ("" when it's the folder name), description, ~tokens, files in folder, has scripts, file name if not SKILL.md]
      const list = compactSkills(ix.skills);
      const skp = commonPrefix(list.map((k) => k.path));
      row.sk = list.map((k) => [k.path.slice(skp.length), k.name === (k.path.split("/").pop() || "(root)") ? "" : k.name, clip(k.description, 120),
        k.tokens ?? 0, k.files || 0, k.scripts ? 1 : 0, ...(k.file ? [k.file] : [])]);
      if (skp) row.skp = skp;
      if (list.length < ix.skills.length) row.skd = ix.skills.length - list.length;
      if (ix.truncated) row.skn = ix.truncated;
      if (ix.commit && ix.commit !== r?.commit) row.skc = ix.commit;
      skillCount += row.sk.length;
    }
    return row;
  });
  const body = rows.map((r) => "  " + JSON.stringify(r)).join(",\n");
  const stamp = new Date().toISOString();
  const text = `{"generated_at":${JSON.stringify(stamp)},"v":1,"repos":${rows.length},"skills":${skillCount},"rows":[\n${body}\n]}\n`;
  await writeFile(out, text);
  // The search index prebuilt for /api/search (see packCorpus), from exactly what was written, tied to it by the stamp.
  await writeFile(pack, packCorpus(buildCorpus(JSON.parse(text).rows), stamp));
  return { repos: rows.length, skills: skillCount };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await buildSearch();
  console.error(`wrote data/search.json: ${r.repos} repos, ${r.skills} skills`);
}
