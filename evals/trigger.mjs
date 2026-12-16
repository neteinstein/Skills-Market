#!/usr/bin/env node
// Trigger eval for Skill Scout with a real agent: installs skills/skill-scout into a scratch project, runs each case
// in evals/trigger-cases.json through `claude -p`, and records whether the skill loaded and whether the catalog search
// ran. Needs the Claude Code CLI, signed in. Costs a few cents per case.
//   node evals/trigger.mjs [--model sonnet] [--runs 1] [--concurrency 4] [--max-turns 4] [--all-settings]
// By default it loads project settings only (--setting-sources project), so skills or plugins you have installed
// yourself (a PDF skill, say) don't answer for Skill Scout. --all-settings measures your real setup instead.
// A 'search' case passes when scout.mjs or /api/search ran; a 'skip' case passes when neither did (loading the skill
// and then stopping at its step 0 is fine). Exits 1 if any case fails.
import { spawn } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const val = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const model = val("--model", "sonnet"), runs = Number(val("--runs", 1)), conc = Number(val("--concurrency", 4)), maxTurns = val("--max-turns", "4");
const root = new URL("..", import.meta.url).pathname;
const { cases } = JSON.parse(await readFile(join(root, "evals/trigger-cases.json"), "utf8"));

const work = await mkdtemp(join(tmpdir(), "scout-trigger-"));
await mkdir(join(work, ".claude/skills"), { recursive: true });
await cp(join(root, "skills/skill-scout"), join(work, ".claude/skills/skill-scout"), { recursive: true });

function runCase(q) {
  return new Promise((resolve) => {
    const p = spawn("claude", ["-p", q, "--output-format", "stream-json", "--verbose", "--model", model, "--max-turns", maxTurns, ...(args.includes("--all-settings") ? [] : ["--setting-sources", "project"])], { cwd: work, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (b) => (out += b));
    p.on("close", () => {
      let loaded = false, searched = false;
      for (const line of out.split("\n")) {
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.type !== "assistant") continue;
        for (const c of e.message?.content || []) {
          if (c.type !== "tool_use") continue;
          if (c.name === "Skill" && /skill-scout/.test(c.input?.skill || "")) loaded = true;
          if (/scout\.mjs(?!\s+--detail)|\/api\/search/.test(JSON.stringify(c.input || {}))) searched = true;
        }
      }
      resolve({ loaded, searched });
    });
  });
}

const jobs = cases.flatMap((c) => Array.from({ length: runs }, () => c));
const results = [];
let next = 0;
await Promise.all(Array.from({ length: conc }, async () => {
  while (next < jobs.length) {
    const c = jobs[next++];
    const r = await runCase(c.q);
    results.push({ ...c, ...r, pass: (c.expect === "search") === r.searched });
    process.stderr.write(results.at(-1).pass ? "." : "F");
  }
}));
await rm(work, { recursive: true, force: true });

const rate = (xs) => `${xs.filter((r) => r.pass).length}/${xs.length}`;
const s = results.filter((r) => r.expect === "search"), k = results.filter((r) => r.expect === "skip");
console.log(`\nSkill Scout trigger eval · model ${model} · ${runs} run(s) per case`);
console.log(`searched when wanted: ${rate(s)} · skipped everyday tasks: ${rate(k)} · skill loaded on everyday tasks: ${k.filter((r) => r.loaded).length}/${k.length} (step 0 should stop these)`);
for (const r of results.filter((r) => !r.pass)) console.log(`✗ [${r.expect}] loaded=${r.loaded} searched=${r.searched} · ${r.q}`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
