#!/usr/bin/env node
// Re-applies scripts/classify.mjs (category + target AI) to data/skills.json without re-crawling GitHub.
import { readFile, writeFile } from "node:fs/promises";
import { categorize, classifyTargets } from "./classify.mjs";

const data = JSON.parse(await readFile("data/skills.json", "utf8"));
for (const s of data.skills) Object.assign(s, { category: categorize(s) }, classifyTargets(s));
const body = data.skills.map((s) => "  " + JSON.stringify(s)).join(",\n");
await writeFile("data/skills.json", `{"generated_at":${JSON.stringify(data.generated_at)},"count":${data.skills.length},"skills":[\n${body}\n]}\n`);
const tally = {};
for (const s of data.skills) tally[s.audience] = (tally[s.audience] || 0) + 1;
console.error(`re-tagged ${data.skills.length} repos`, tally);
