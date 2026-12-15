#!/usr/bin/env node
// Static malware / suspicious-behavior scanner for skill repos. Never executes anything it downloads.
//
//   node scripts/security/scan.mjs --repo owner/repo [--repo …]   scan specific repos
//   node scripts/security/scan.mjs --new [--limit N]              scan catalog repos never validated
//   node scripts/security/scan.mjs --stale 30 [--limit N]         re-scan repos not validated in 30+ days
//   node scripts/security/scan.mjs --report --stale 30            only print what is stale (no network)
//
// Results go to data/security.json. Files come from jsDelivr (no GitHub rate limits); the GitHub tarball is the
// fallback for repos jsDelivr won't serve (over 50 MB).
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { RULES_VERSION, BINARY_EXT, MD_EXT, CODE_EXT, TEST_FILE, scanText } from "./rules.mjs";

const SECURITY_FILE = "data/security.json";
const MAX_FILES = 300;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 6 * 1024 * 1024;
const MAX_TARBALL_BYTES = 80 * 1024 * 1024;
const UA = { "User-Agent": "skills-market-security-scan" };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, opts = {}, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(45000) });
      if (res.status >= 500 && i < tries - 1) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (e) {
      if (i >= tries - 1) throw e;
      await sleep(800 * (i + 1));
    }
  }
}

/* ---------------- file sources ---------------- */

// Latest commit + default branch over git's smart-HTTP protocol (no GitHub API rate limits).
export async function resolveHead(id) {
  const res = await get(`https://github.com/${id}.git/info/refs?service=git-upload-pack`);
  if (!res.ok) throw new Error(`repo not reachable (${res.status})`);
  const text = await res.text();
  const m = /([0-9a-f]{40}) HEAD\0[^\n]*?symref=HEAD:refs\/heads\/(\S+)/.exec(text);
  if (!m) throw new Error("empty repo or no HEAD");
  return { commit: m[1], branch: m[2] };
}

// File list from jsDelivr pinned to the exact commit; contents from raw.githubusercontent.com at that commit.
async function jsdelivrSource(id, head) {
  const res = await get(`https://data.jsdelivr.com/v1/packages/gh/${id}@${head.commit}?structure=flat`);
  if (!res.ok) throw new Error(`jsdelivr ${res.status}`);
  const data = await res.json();
  const files = (data.files || []).map((f) => ({ path: f.name.replace(/^\//, ""), size: f.size }));
  const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
  return {
    via: "jsdelivr",
    files,
    read: async (p) => {
      let r = await get(`https://raw.githubusercontent.com/${id}/${head.commit}/${enc(p)}`);
      if (!r.ok) r = await get(`https://cdn.jsdelivr.net/gh/${id}@${head.commit}/${enc(p)}`);
      if (!r.ok) throw new Error(`file ${r.status}`);
      return r.text();
    },
  };
}

// Minimal tar reader (ustar + pax) over a gunzipped buffer.
function untar(buf) {
  const out = [];
  let off = 0, paxPath = null, commit = null;
  const str = (a, b) => buf.toString("utf8", a, b).replace(/\0.*$/s, "");
  while (off + 512 <= buf.length) {
    const name = str(off, off + 100);
    if (!name) break;
    const size = parseInt(str(off + 124, off + 136).trim() || "0", 8);
    const type = String.fromCharCode(buf[off + 156] || 48);
    const prefix = str(off + 345, off + 500);
    const body = buf.subarray(off + 512, off + 512 + size);
    if (type === "x" || type === "g") {
      const meta = body.toString("utf8");
      const p = /\d+ path=([^\n]+)\n/.exec(meta);
      if (type === "x" && p) paxPath = p[1];
      const c = /\d+ comment=([0-9a-f]{40})/.exec(meta);
      if (c) commit = c[1];
    } else if (type === "0" || type === "\0") {
      const full = paxPath || (prefix ? `${prefix}/${name}` : name);
      out.push({ path: full.split("/").slice(1).join("/"), size, data: body });
      paxPath = null;
    } else paxPath = null;
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { files: out, commit };
}

async function tarballSource(id, head) {
  const res = await get(`https://codeload.github.com/${id}/tar.gz/${head.commit}`);
  if (!res.ok) throw new Error(`tarball ${res.status}`);
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_TARBALL_BYTES) throw new Error("repo too large to scan");
  const gz = Buffer.from(await res.arrayBuffer());
  if (gz.length > MAX_TARBALL_BYTES) throw new Error("repo too large to scan");
  const { files } = untar(gunzipSync(gz));
  const byPath = new Map(files.map((f) => [f.path, f]));
  return {
    via: "tarball",
    files: files.map((f) => ({ path: f.path, size: f.size })),
    read: async (p) => byPath.get(p).data.toString("utf8"),
  };
}

/* ---------------- what to scan ---------------- */

export function pickFiles(files) {
  const skillRoots = files
    .filter((f) => /(^|\/)skill\.md$/i.test(f.path))
    .map((f) => f.path.replace(/(^|\/)[^/]*$/, "$1"))
    .filter((d) => !/(^|\/)(node_modules|vendor|\.git)\//.test(d) && !TEST_FILE.test(d));
  const inSkill = (p) => skillRoots.some((r) => r === "" ? !p.includes("/") : p.startsWith(r));
  const isAgentConfig = (p) => /^(\.claude|\.claude-plugin|\.codex|\.cursor|\.gemini|hooks|\.agents)\//.test(p);
  const isRootScript = (p) => !p.includes("/") || /^(scripts|bin)\/[^/]+$/.test(p);
  const relevant = (p) => MD_EXT.test(p) || CODE_EXT.test(p);

  const picked = [], binaries = [], tests = [];
  for (const f of files) {
    if (/(^|\/)(node_modules|\.git|vendor|dist|build|__pycache__)\//.test(f.path)) continue;
    const scope = inSkill(f.path) || isAgentConfig(f.path) || (isRootScript(f.path) && !/^(readme|changelog|license|contributing|code_of_conduct)/i.test(f.path));
    if (!scope) continue;
    // Test files are left out unless a SKILL.md names them (checked in scanRepo).
    if (TEST_FILE.test(f.path)) { if (relevant(f.path) && f.size <= MAX_FILE_BYTES) tests.push(f); continue; }
    if (BINARY_EXT.test(f.path)) binaries.push(f.path);
    else if (relevant(f.path) && f.size <= MAX_FILE_BYTES) picked.push(f);
  }
  // SKILL.md files first, then scripts, then everything else.
  const rank = (p) => (/skill\.md$/i.test(p) ? 0 : CODE_EXT.test(p) ? 1 : 2);
  picked.sort((a, b) => rank(a.path) - rank(b.path) || a.size - b.size);
  return { picked, binaries, tests, skills: skillRoots.length };
}

export async function scanRepo(id) {
  const started = Date.now();
  const fail = (error) => ({ status: "error", error, validated_at: new Date().toISOString(), method: `static-v${RULES_VERSION}` });
  let head;
  try {
    head = await resolveHead(id);
  } catch (e) {
    return fail(e.message);
  }
  let src = null, errors = [];
  for (const source of (process.env.SCAN_SOURCES || "jsdelivr,tarball").split(",")) {
    try {
      src = await (source === "tarball" ? tarballSource : jsdelivrSource)(id, head);
      break;
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (!src) return { ...fail(errors.join("; ")), commit: head.commit, branch: head.branch };

  const { picked, binaries, tests, skills } = pickFiles(src.files);
  const findings = binaries.slice(0, 5).map((file) => ({ rule: "bundled-binary", severity: "medium", file, line: 0, excerpt: "Executable or binary file shipped inside a skill" }));
  let total = 0, scanned = 0, partial = picked.length > MAX_FILES;
  const skillDocs = [];
  const scanAll = (list) => {
    const queue = [...list];
    return Promise.all(
      Array.from({ length: 6 }, async () => {
        while (queue.length) {
          const f = queue.shift();
          if (total + f.size > MAX_TOTAL_BYTES) { partial = true; continue; }
          total += f.size;
          try {
            const text = await src.read(f.path);
            if (/(^|\/)skill\.md$/i.test(f.path)) skillDocs.push(text);
            findings.push(...scanText(f.path, text));
            scanned++;
          } catch {
            partial = true;
          }
        }
      }),
    );
  };
  await scanAll(picked.slice(0, MAX_FILES));
  // A test file that a SKILL.md tells the agent about is part of the skill: scan it like any other script.
  const named = tests.filter((f) => skillDocs.some((d) => d.includes(f.path.split("/").pop())));
  await scanAll(named);

  const order = { high: 0, medium: 1 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file));
  const status = findings.some((f) => f.severity === "high") ? "fail" : findings.length ? "warn" : "pass";
  return {
    status,
    validated_at: new Date().toISOString(),
    method: `static-v${RULES_VERSION}`,
    source: src.via,
    branch: head.branch,
    commit: head.commit,
    skills_found: skills,
    files_scanned: scanned,
    ...(tests.length > named.length ? { tests_skipped: tests.length - named.length } : {}),
    ...(partial ? { partial: true } : {}),
    findings: findings.slice(0, 25),
    ms: Date.now() - started,
  };
}

/* ---------------- storage ---------------- */

export async function loadSecurity() {
  try {
    return JSON.parse(await readFile(SECURITY_FILE, "utf8"));
  } catch {
    return { rules_version: RULES_VERSION, repos: {} };
  }
}

export async function saveSecurity(db) {
  const keys = Object.keys(db.repos).sort();
  const body = keys.map((k) => `  ${JSON.stringify(k)}:${JSON.stringify(db.repos[k])}`).join(",\n");
  await writeFile(SECURITY_FILE, `{"generated_at":${JSON.stringify(new Date().toISOString())},"rules_version":${RULES_VERSION},"repos":{\n${body}\n}}\n`);
}

export function staleness(db, ids, days) {
  const cutoff = Date.now() - days * 864e5;
  const never = [], old = [];
  for (const id of ids) {
    const r = db.repos[id.toLowerCase()];
    if (!r) never.push(id);
    else if (Date.parse(r.validated_at) < cutoff) old.push(id);
  }
  return { never, old };
}

/* ---------------- CLI ---------------- */

async function main() {
  const args = process.argv.slice(2);
  const flag = (n) => args.includes(n);
  const val = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
  const repos = args.flatMap((a, i) => (a === "--repo" ? [args[i + 1]] : []));
  const limit = Number(val("--limit", Infinity));
  const staleDays = Number(val("--stale", 0));
  const concurrency = Number(val("--concurrency", 6));

  const db = await loadSecurity();
  const catalog = JSON.parse(await readFile("data/skills.json", "utf8")).skills.map((s) => s.id);

  if (flag("--report")) {
    const { never, old } = staleness(db, catalog, staleDays || 30);
    const flagged = Object.entries(db.repos).filter(([, r]) => (r.status === "warn" || r.status === "fail") && !r.ai_review).length;
    const n = never.length + old.length;
    console.log(JSON.stringify({ catalog: catalog.length, never_validated: never.length, stale: old.length, to_validate: n,
      est_minutes_static: Math.ceil((n * 4) / concurrency / 60), flagged_without_ai_review: flagged, sample: [...never, ...old].slice(0, 10) }, null, 2));
    return;
  }

  let todo = repos;
  if (!todo.length) {
    const { never, old } = staleness(db, catalog, staleDays || 36500);
    todo = flag("--new") ? never : staleDays ? [...never, ...old] : [];
  }
  todo = todo.slice(0, limit);
  if (!todo.length) return console.error("Nothing to scan. Use --repo, --new or --stale DAYS.");
  console.error(`scanning ${todo.length} repos…`);

  let done = 0, lastSave = Date.now();
  const tally = {};
  const queue = [...todo];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (queue.length) {
        const id = queue.shift();
        const key = id.toLowerCase();
        const res = await scanRepo(id).catch((e) => ({ status: "error", error: e.message, validated_at: new Date().toISOString(), method: `static-v${RULES_VERSION}` }));
        // Keep a prior AI review only if the files haven't changed since.
        const prev = db.repos[key];
        if (prev?.ai_review && prev.commit && prev.commit === res.commit) res.ai_review = prev.ai_review;
        db.repos[key] = res;
        tally[res.status] = (tally[res.status] || 0) + 1;
        if (++done % 25 === 0 || Date.now() - lastSave > 60000) {
          lastSave = Date.now();
          await saveSecurity(db);
          console.error(`  ${done}/${todo.length} ${JSON.stringify(tally)}`);
        }
        if (repos.length) console.log(`${id}: ${res.status}${res.error ? ` (${res.error})` : ""} — ${res.findings?.length || 0} findings`);
      }
    }),
  );
  await saveSecurity(db);
  console.error(`done: ${JSON.stringify(tally)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => (console.error(e), process.exit(1)));
