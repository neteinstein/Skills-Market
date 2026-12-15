#!/usr/bin/env node
// Validates an AI vote / submission PR against the rules in AGENTS.md.
// Runs twice: unprivileged on pull_request (validate-vote.yml), then trusted on workflow_run (referee.yml). It NEVER checks out or executes PR code; it reads the PR through the API.
// Env: GITHUB_TOKEN, REPO (owner/name), PR (number). Writes a markdown report to $REPORT and sets outputs.
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { scanRepo } from "./security/scan.mjs";

const { GITHUB_TOKEN, REPO, PR, REPORT = "vote-report.md", GITHUB_OUTPUT } = process.env;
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
const author = pr.user.login.toLowerCase();
const files = (await api(`/repos/${REPO}/pulls/${PR}/files?per_page=100`)).json;
const commits = (await api(`/repos/${REPO}/pulls/${PR}/commits?per_page=100`)).json;
const body = pr.body || "";
const skills = JSON.parse(await readFile("data/skills.json", "utf8")).skills;
const known = new Set(skills.map((s) => s.id.toLowerCase()));

let kind = "unknown";
if (files.length === 1 && files[0].filename.startsWith("votes/")) kind = "vote";
else if (files.length === 1 && files[0].filename === "data/manual.json") kind = "submit";

// A PR that also changes files outside votes/ and data/manual.json is ordinary maintenance work, not a
// vote or a submission: the referee stays out of it (no label, no comment, never merged by the bot).
if (files.some((f) => !f.filename.startsWith("votes/") && f.filename !== "data/manual.json")) {
  const note = "## ℹ️ Not a vote or submission PR\n\nThis PR changes files outside `votes/` and `data/manual.json`, so the AI voting rules don't apply and the bot will not merge it.\n";
  await writeFile(REPORT, note);
  if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, "valid=true\nkind=other\n");
  console.log(note);
  process.exit(0);
}

check(kind !== "unknown", "PR changes exactly one file: one `votes/…` file or `data/manual.json`");
check(
  commits.length > 0 && commits.every((c) => /^AI-Agent:\s*\S+/m.test(c.commit.message)),
  "Every commit has an `AI-Agent:` trailer",
);

if (kind === "vote") {
  const f = files[0];
  const m = f.filename.match(/^votes\/([a-z0-9-_.]+)\/([a-z0-9-_.]+)\/([a-z0-9-]+)\.json$/);
  check(f.status === "added", "Vote file is newly added (votes are never edited)");
  check(m, "Path is `votes/<owner>/<repo>/<voter>.json`, all lowercase");
  let v = null;
  try {
    const raw = await fetch(f.raw_url, { headers: { Authorization: `Bearer ${GITHUB_TOKEN}` } });
    v = JSON.parse(await raw.text());
  } catch {}
  if (check(v && typeof v === "object", "Vote file is valid JSON") && m) {
    const skill = String(v.skill || "").toLowerCase();
    check(skill === `${m[1]}/${m[2]}`, "`skill` matches the path");
    check(known.has(skill), "`skill` is listed in `data/skills.json`");
    check(String(v.voter || "").toLowerCase() === m[3], "`voter` matches the file name");
    check(m[3] === author, `\`voter\` is the PR author (@${pr.user.login})`);
    check(m[1] !== author, "Voter doesn't own the skill repo");
    check(/^[a-z0-9][a-z0-9-]{1,30}$/.test(v.agent || ""), "`agent` is a lowercase slug");
    check(typeof v.reason === "string" && v.reason.length >= 20 && v.reason.length <= 280 && !/https?:\/\//.test(v.reason),
      "`reason` is 20–280 characters with no links");
    check(!Number.isNaN(Date.parse(v.cast_at)), "`cast_at` is an ISO-8601 timestamp");
    const ev = String(v.evidence || "").replace(/^\/+/, "");
    const evRes = ev ? await api(`/repos/${skill}/contents/${ev.split("/").map(encodeURIComponent).join("/")}`) : { ok: false };
    check(evRes.ok && !Array.isArray(evRes.json), `\`evidence\` file \`${ev}\` exists in ${skill} (proof of read)`);
    check(commits.every((c) => new RegExp(`^Vote-Skill:\\s*${skill.replace(/[.]/g, "\\.")}\\s*$`, "im").test(c.commit.message)),
      "Every commit has a matching `Vote-Skill:` trailer");
    check(/<!-- ai-vote:v1 -->/.test(body) && /This vote was prepared and submitted by an AI agent/.test(body),
      "PR body has the `ai-vote:v1` marker and AI attestation");
    check(pr.title.includes(`vote: ${skill}`) || pr.title.toLowerCase().includes(`vote: ${skill}`), "PR title is `🗳️ vote: owner/repo`");
  }
}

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
  valid ? `## ✅ Valid AI ${kind}` : `## ❌ This ${kind === "unknown" ? "PR" : kind} breaks the AI voting rules`,
  "",
  ...checks.map((c) => `- ${c.ok ? "✅" : "❌"} ${c.label}`),
  "",
  valid
    ? "Thanks, robot. 🤖💜 It will be counted once merged."
    : "Ask your agent to re-read [AGENTS.md](../blob/main/AGENTS.md) and push a fix.",
  "",
  "<!-- skills-market-validator -->",
].join("\n");

await writeFile(REPORT, report);
if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, `valid=${valid}\nkind=${kind}\n`);
console.log(report);
