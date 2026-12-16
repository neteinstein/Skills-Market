#!/usr/bin/env node
// Per-skill index: every SKILL.md in every catalog repo, with its folder, name, description and size, pinned to the
// commit the security scan vetted. Lets an agent pick one skill and fetch one file instead of exploring a repo.
//
//   node scripts/skill-index.mjs --missing [--limit N] [--concurrency 12]   index repos whose scanned commit isn't indexed
//   node scripts/skill-index.mjs --repo owner/repo                          (re)index specific repos
//
// The security scan (scan.mjs) records the same data on every scan, so this is only needed to backfill.
// Results go to data/skill-index.json; run scripts/build-search.mjs afterwards to refresh data/search.json.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { CODE_EXT, TEST_FILE } from "./security/rules.mjs";

export const INDEX_FILE = "data/skill-index.json";
const MAX_SKILLS = 300; // per repo; giant collections are cut (and marked) rather than bloating the index
const MAX_DESC = 400;

/* ---------------- SKILL.md parsing ---------------- */

const unquote = (s) => {
  s = s.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1);
  return s.replace(/\\"/g, '"').replace(/''/g, "'");
};

// A small YAML-frontmatter reader: enough for `name:` and `description:` (plain, quoted, folded `>` or literal `|`,
// and plain scalars continued on indented lines). Falls back to the first heading and paragraph of the body.
export function parseSkillDoc(text) {
  text = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const out = {};
  let body = text;
  const fm = /^---[ \t]*\n([\s\S]*?)\n(---|\.\.\.)[ \t]*(\n|$)/.exec(text);
  if (fm) {
    body = text.slice(fm[0].length);
    const lines = fm[1].split("\n");
    for (let i = 0; i < lines.length; i++) {
      const m = /^(name|description)\s*:\s*(.*)$/.exec(lines[i]);
      if (!m) continue;
      const key = m[1];
      let val = m[2].trim();
      const cont = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) cont.push(lines[++i].trim());
      if (/^[>|][-+]?\d*$/.test(val)) val = cont.join(val.startsWith("|") ? "\n" : " ");
      else if (cont.length) val = [val, ...cont].join(" ");
      out[key] = unquote(val).replace(/\s+/g, " ").trim();
    }
  }
  if (!out.name) {
    const h = /^#\s+(.+)$/m.exec(body);
    if (h) out.name = h[1].trim();
  }
  if (!out.description) {
    const para = body.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !/^(#|```|<|!\[|\||[-*]\s|>)/.test(p));
    if (para) out.description = para.replace(/\s+/g, " ");
  }
  if (out.name) out.name = out.name.slice(0, 80);
  if (out.description) out.description = out.description.slice(0, MAX_DESC);
  return out;
}

export const estimateTokens = (text) => Math.ceil(Buffer.byteLength(String(text || ""), "utf8") / 4);

/* ---------------- describing a repo's skills ---------------- */

// `files`: [{path, size}] of the whole repo at one commit. `docs`: Map of SKILL.md path → text (missing ones are
// listed by folder name only). Returns one entry per skill folder.
export function describeSkills(files, docs) {
  const skillMds = files
    .map((f) => f.path)
    .filter((p) => /(^|\/)skill\.md$/i.test(p) && !/(^|\/)(node_modules|vendor|\.git)\//.test(p))
    .filter((p) => !TEST_FILE.test(p.replace(/[^/]*$/, "")))
    .sort();
  const roots = skillMds.map((p) => p.replace(/(^|\/)[^/]*$/, ""));
  // Each file belongs to the nearest skill folder above it (nested skills own their own files).
  const rootSet = new Set(roots);
  const owned = new Map(roots.map((r) => [r, []]));
  for (const f of files) {
    if (/(^|\/)(node_modules|vendor|\.git)\//.test(f.path)) continue;
    let dir = f.path.replace(/(^|\/)[^/]*$/, "");
    for (;;) {
      if (rootSet.has(dir)) { owned.get(dir).push(f); break; }
      if (!dir) break;
      dir = dir.replace(/(^|\/)[^/]*$/, "");
    }
  }
  const skills = skillMds.slice(0, MAX_SKILLS).map((md, i) => {
    const dir = roots[i];
    const own = owned.get(dir);
    const text = docs.get(md);
    const meta = text != null ? parseSkillDoc(text) : {};
    const entry = { path: dir, name: meta.name || dir.split("/").pop() || "(root)" };
    if (!md.endsWith("SKILL.md")) entry.file = md.split("/").pop();
    if (meta.description) entry.description = meta.description;
    const size = files.find((f) => f.path === md)?.size;
    entry.tokens = text != null ? estimateTokens(text) : size > 1 ? Math.ceil(size / 4) : null;
    entry.files = own.length;
    if (own.some((f) => f.path !== md && CODE_EXT.test(f.path) && !/\.(json|ya?ml|toml)$/i.test(f.path))) entry.scripts = true;
    return entry;
  });
  return { skills, ...(skillMds.length > MAX_SKILLS ? { truncated: skillMds.length } : {}) };
}

/* ---------------- storage ---------------- */

export async function loadIndex() {
  try {
    return JSON.parse(await readFile(INDEX_FILE, "utf8"));
  } catch {
    return { repos: {} };
  }
}

export async function saveIndex(db) {
  const keys = Object.keys(db.repos).sort();
  const body = keys.map((k) => `  ${JSON.stringify(k)}:${JSON.stringify(db.repos[k])}`).join(",\n");
  await writeFile(INDEX_FILE, `{"generated_at":${JSON.stringify(new Date().toISOString())},"repos":{\n${body}\n}}\n`);
}

/* ---------------- backfill CLI ---------------- */

// Reads only the SKILL.md files (not the whole repo) at the commit the security scan pinned.
export async function indexRepo(id, commit, branch) {
  const { openSource } = await import("./security/scan.mjs");
  const src = await openSource(id, { commit, branch });
  const docs = new Map();
  const mds = src.files.filter((f) => /(^|\/)skill\.md$/i.test(f.path) && f.size <= 256 * 1024).slice(0, MAX_SKILLS);
  const queue = [...mds];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const f = queue.shift();
      try { docs.set(f.path, await src.read(f.path)); } catch {}
    }
  }));
  return { commit, indexed_at: new Date().toISOString(), ...describeSkills(src.files, docs) };
}

async function main() {
  const args = process.argv.slice(2);
  const val = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
  const repos = args.flatMap((a, i) => (a === "--repo" ? [args[i + 1]] : []));
  const limit = Number(val("--limit", Infinity));
  const concurrency = Number(val("--concurrency", 12));
  const security = JSON.parse(await readFile("data/security.json", "utf8")).repos;
  const catalog = JSON.parse(await readFile("data/skills.json", "utf8")).skills.map((s) => s.id);
  const db = await loadIndex();

  let todo = repos.length ? repos : args.includes("--missing")
    ? catalog.filter((id) => { const s = security[id.toLowerCase()]; return s?.commit && db.repos[id.toLowerCase()]?.commit !== s.commit; })
    : [];
  todo = todo.slice(0, limit);
  if (!todo.length) return console.error("Nothing to index. Use --missing or --repo owner/repo.");
  console.error(`indexing ${todo.length} repos…`);
  let done = 0, failed = 0, last = Date.now();
  const queue = [...todo];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (queue.length) {
      const id = queue.shift();
      const s = security[id.toLowerCase()];
      if (!s?.commit) { failed++; continue; }
      try {
        db.repos[id.toLowerCase()] = await indexRepo(id, s.commit, s.branch);
      } catch (e) {
        failed++;
        if (repos.length) console.error(`${id}: ${e.message}`);
      }
      if (++done % 50 === 0 || Date.now() - last > 60000) {
        last = Date.now();
        await saveIndex(db);
        console.error(`  ${done}/${todo.length} (${failed} failed)`);
      }
    }
  }));
  await saveIndex(db);
  console.error(`done: ${done - failed} indexed, ${failed} failed`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => (console.error(e), process.exit(1)));
