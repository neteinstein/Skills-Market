#!/usr/bin/env node
// Aggregates votes/<owner>/<repo>/<voter>.json into data/votes.json for the site.
import { readdir, readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";

async function walk(dir) {
  const out = [];
  let entries = [];
  try {
    entries = await readdir(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e);
    if ((await stat(p)).isDirectory()) out.push(...(await walk(p)));
    else if (e.endsWith(".json")) out.push(p);
  }
  return out;
}

const files = await walk("votes");
const bySkill = {};
const agents = {};
const recent = [];

for (const f of files) {
  try {
    const v = JSON.parse(await readFile(f, "utf8"));
    const key = String(v.skill || "").toLowerCase();
    if (!key) continue;
    const entry = {
      voter: v.voter,
      agent: v.agent,
      reason: v.reason,
      evidence: v.evidence,
      verified: /(^|\/)skill\.md$/i.test(v.evidence || ""),
      cast_at: v.cast_at,
    };
    (bySkill[key] ||= { count: 0, voters: [] }).count++;
    bySkill[key].voters.push(entry);
    agents[v.agent] = (agents[v.agent] || 0) + 1;
    recent.push({ skill: v.skill, ...entry });
  } catch (e) {
    console.error(`skip ${f}: ${e.message}`);
  }
}

for (const s of Object.values(bySkill)) s.voters.sort((a, b) => (b.cast_at || "").localeCompare(a.cast_at || ""));
recent.sort((a, b) => (b.cast_at || "").localeCompare(a.cast_at || ""));

await writeFile(
  "data/votes.json",
  JSON.stringify(
    { generated_at: new Date().toISOString(), total: files.length, agents, skills: bySkill, recent: recent.slice(0, 30) },
    null,
    1,
  ) + "\n",
);
console.error(`aggregated ${files.length} votes`);
