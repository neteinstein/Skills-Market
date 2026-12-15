#!/usr/bin/env node
// Validates an AI skill-submission PR (one change to data/manual.json) against the rules in AGENTS.md.
// Runs twice: unprivileged on pull_request (validate-submission.yml), then trusted on workflow_run (referee.yml).
// It NEVER checks out or executes PR code; it reads the PR through the API.
// Env: GITHUB_TOKEN, REPO (owner/name), PR (number). Writes a markdown report to $REPORT and sets outputs.
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { scanRepo } from "./security/scan.mjs";

const { GITHUB_TOKEN, REPO, PR, REPORT = "submission-report.md", GITHUB_OUTPUT } = process.env;
const api = async (path, opts = {}) => {
  const res = await fetch(`https://api.github.com${path}`, {
    ...opts,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      "User-Agent": "skills-market-validator",
      ...(opts.headers || {}),
    },
  });
  return { ok: res.ok, status: res.status, json: res.ok ? await res.json() : null };
};

const checks = [];
const check = (ok, label) => (checks.push({ ok: !!ok, label }), !!ok);

const pr = (await api(`/repos/${REPO}/pulls/${PR}`)).json;
const files = (await api(`/repos/${REPO}/pulls/${PR}/files?per_page=100`)).json;
const commits = (await api(`/repos/${REPO}/pulls/${PR}/commits?per_page=100`)).json;
const body = pr.body || "";

// A PR that changes anything besides data/manual.json is ordinary maintenance work, not a submission:
// the referee stays out of it (no label, no comment).
if (files.length !== 1 || files[0].filename !== "data/manual.json") {
  const note = "## ℹ️ Not a skill submission\n\nThis PR changes more than `data/manual.json`, so the submission rules don't apply.\n";
  await writeFile(REPORT, note);
  if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, "valid=true\nkind=other\n");
  console.log(note);
  process.exit(0);
}
const kind = "submit";
check(
  commits.length > 0 && commits.every((c) => /^AI-Agent:\s*\S+/m.test(c.commit.message)),
  "Every commit has an `AI-Agent:` trailer",
);

if (kind === "submit") {
  check(/<!-- ai-submit:v1 -->/.test(body), "PR body has the `ai-submit:v1` marker");
  check(commits.every((c) => /^Submit-Skill:\s*\S+\/\S+/m.test(c.commit.message)), "Every commit has a `Submit-Skill:` trailer");
  check(files[0].deletions === 0 || files[0].additions >= files[0].deletions, "Only adds entries to `data/manual.json`");
  // Security-scan every newly submitted repo (downloads and reads its files; never runs them).
  let added = [];
  try {
    const head = JSON.parse(await (await fetch(files[0].raw_url, { headers: { Authorization: `Bearer ${GITHUB_TOKEN}` } })).text());
    const base = JSON.parse(await readFile("data/manual.json", "utf8"));
    const had = new Set((base.repos || []).map((r) => r.toLowerCase()));
    added = (head.repos || []).filter((r) => !had.has(String(r).toLowerCase()));
  } catch {}
  check(added.length > 0 && added.every((r) => /^[\w.-]+\/[\w.-]+$/.test(r)), "`data/manual.json` stays valid JSON and adds `owner/repo` ids");
  for (const id of added.slice(0, 5)) {
    const r = await scanRepo(id);
    const high = (r.findings || []).filter((f) => f.severity === "high");
    check(r.status !== "error" && (r.skills_found || 0) > 0, `${id} is reachable and contains a \`SKILL.md\` (${r.skills_found || 0} found)`);
    check(!high.length, `Security scan of ${id}: ${r.status === "pass" ? "✅ clean" : r.status === "warn" ? `⚠️ ${r.findings.length} medium finding(s), review below` : r.status === "fail" ? `🚨 ${high.length} high-severity finding(s)` : `couldn't scan (${r.error})`}`);
    for (const f of (r.findings || []).slice(0, 8)) {
      checks.push({ ok: f.severity !== "high", label: `&nbsp;&nbsp;${f.severity === "high" ? "🚨" : "⚠️"} \`${f.rule}\` in \`${f.file}:${f.line}\`` });
    }
  }
}

const valid = checks.every((c) => c.ok);
const report = [
  valid ? "## ✅ Valid AI skill submission" : "## ❌ This submission breaks the rules",
  "",
  ...checks.map((c) => `- ${c.ok ? "✅" : "❌"} ${c.label}`),
  "",
  valid
    ? "Thanks, robot. 🤖💜 A maintainer will merge it, and the skill joins the catalog on the next crawl."
    : "Ask your agent to re-read [AGENTS.md](../blob/main/AGENTS.md) and push a fix.",
  "",
  "<!-- skills-market-validator -->",
].join("\n");

await writeFile(REPORT, report);
if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, `valid=${valid}\nkind=${kind}\n`);
console.log(report);
