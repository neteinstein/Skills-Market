#!/usr/bin/env node
// Offline ranking eval for Skill Scout's search (no network, no model): runs each case in evals/ranking-cases.json
// against the committed data/search.json and checks whether a relevant skill shows up at #1 and in the top 3.
//   node evals/ranking.mjs [--verbose] [--json] [--min-hit3 0.85]
// A result counts as relevant when its picked skill's name, folder or description (or, for a repo with no indexed
// skills, the repo's name and description) matches the case's regex. Exits 1 if hit@3 drops below --min-hit3.
import { readFile } from "node:fs/promises";
import { buildCorpus, search } from "../skills/skill-scout/scripts/scout.mjs";

const root = new URL("..", import.meta.url);
const args = process.argv.slice(2);
const val = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const minHit3 = Number(val("--min-hit3", 0.85));

const { cases } = JSON.parse(await readFile(new URL("evals/ranking-cases.json", root), "utf8"));
const data = JSON.parse(await readFile(new URL("data/search.json", root), "utf8"));
const corpus = buildCorpus(data.rows);

const textOf = ({ row: r, skill }) => {
  const k = skill >= 0 ? r.sk[skill] : null;
  return k ? `${k[1] || ""} ${k[0]} ${k[2] || ""}` : `${r.n} ${r.d || ""}`;
};

const results = cases.map((c) => {
  const res = search(corpus, c.q, { ai: "claude", limit: 5 });
  const re = new RegExp(c.relevant, "i");
  const top = res.top.map((t) => ({ id: t.row.id, skill: t.skill >= 0 ? t.row.sk[t.skill][0] || "(root)" : null, ok: re.test(textOf(t)) }));
  const rank = top.findIndex((t) => t.ok) + 1;
  return { q: c.q, rank, confidence: res.confidence.level, top };
});

const n = results.length;
const hit1 = results.filter((r) => r.rank === 1).length / n;
const hit3 = results.filter((r) => r.rank >= 1 && r.rank <= 3).length / n;
const mrr = results.reduce((a, r) => a + (r.rank ? 1 / r.rank : 0), 0) / n;
const conf = results.reduce((a, r) => ((a[r.confidence] = (a[r.confidence] || 0) + 1), a), {});
// A "clear pick" that is wrong is the costly mistake: the skill tells the agent not to look further.
const wrongClear = results.filter((r) => r.confidence === "clear" && r.rank !== 1);

if (args.includes("--json")) console.log(JSON.stringify({ n, hit1, hit3, mrr, confidence: conf, results }, null, 2));
else {
  const pct = (x) => `${(x * 100).toFixed(0)}%`;
  console.log(`Skill Scout ranking eval · ${n} cases · catalog ${data.generated_at}`);
  console.log(`hit@1 ${pct(hit1)} · hit@3 ${pct(hit3)} · MRR ${mrr.toFixed(2)} · confidence ${Object.entries(conf).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  console.log(`wrong "clear pick": ${wrongClear.length}`);
  for (const r of results) {
    if (r.rank === 1 && !args.includes("--verbose")) continue;
    console.log(`\n${r.rank === 1 ? "✓" : r.rank ? `~ #${r.rank}` : "✗"} [${r.confidence}] ${r.q}`);
    for (const t of r.top.slice(0, 3)) console.log(`   ${t.ok ? "+" : "-"} ${t.id}:${t.skill}`);
  }
}
if (hit3 < minHit3) {
  console.error(`\nhit@3 ${hit3.toFixed(2)} is below --min-hit3 ${minHit3}`);
  process.exit(1);
}
