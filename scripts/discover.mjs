#!/usr/bin/env node
// Discovers open-source AI agent skills and writes data/skills.json.
// Sources: GitHub (topics, keyword search, awesome lists, code search), npm, GitLab and the ClawHub feed.
// Works unauthenticated (slow, search-only) or with GITHUB_TOKEN (adds code search for SKILL.md files).
// REGISTRIES_ONLY=1 keeps the GitHub entries already in data/skills.json and refreshes only the other sources.
import { readFile, writeFile } from "node:fs/promises";
import { categorize, classifyTargets, looksLikeSkill } from "./classify.mjs";
import { fetchClawhub, fetchGitlab, fetchNpm, githubRepoOf } from "./registries.mjs";

const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const PER_QUERY_PAGES = Number(process.env.PAGES || 10); // 100 repos per page; GitHub caps a query at 1000 results
const MIN_STARS = Number(process.env.MIN_STARS || 3);
const MAX_REPOS = Number(process.env.MAX_REPOS || 3000);
const REGISTRIES_ONLY = process.env.REGISTRIES_ONLY === "1";
const NPM_MIN_WEEKLY = Number(process.env.NPM_MIN_WEEKLY || 100);
// Registries to read; set e.g. REGISTRIES="npm,gitlab" to skip one, or "" for GitHub only.
const REGISTRIES = new Set((process.env.REGISTRIES ?? "npm,gitlab,clawhub").split(",").filter(Boolean));

// Repository searches. Topics first, then keyword searches over name/description/readme.
const QUERIES = [
  "topic:agent-skills",
  "topic:claude-skills",
  "topic:claude-code-skills",
  "topic:claude-skill",
  "topic:agent-skill",
  "topic:skills-md",
  "topic:codex-skills",
  "topic:skill-md",
  "topic:anthropic-skills",
  "topic:cursor-skills",
  "topic:gemini-skills",
  "topic:ai-skills",
  "topic:agentskills",
  "topic:claude-code-plugin",
  '"agent skills" in:name,description',
  '"claude skills" in:name,description',
  '"SKILL.md" in:readme',
  '"agent skill" in:description',
  '"claude code skill" in:description',
  '"codex skill" in:description',
];

// Curated "awesome" lists on the web: every GitHub repo they link to is checked for skills.
const AWESOME_LISTS = [
  "travisvn/awesome-claude-skills",
  "ComposioHQ/awesome-claude-skills",
  "VoltAgent/awesome-agent-skills",
  "BehiSecc/awesome-claude-skills",
  "skillmatic-ai/awesome-agent-skills",
  "heilcheng/awesome-agent-skills",
];

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "skills-market-discovery",
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gh(url, attempt = 0) {
  const res = await fetch(url, { headers });
  if ((res.status === 403 || res.status === 429) && attempt < 5) {
    const reset = Number(res.headers.get("x-ratelimit-reset") || 0) * 1000;
    const wait = Math.min(Math.max(reset - Date.now(), 7000), 65000);
    console.error(`rate limited, waiting ${Math.round(wait / 1000)}s`);
    await sleep(wait);
    return gh(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

function slim(r, source) {
  return {
    id: r.full_name,
    origin: "github",
    name: r.name,
    owner: r.owner?.login,
    avatar: r.owner?.avatar_url,
    url: r.html_url,
    description: (r.description || "").slice(0, 300),
    stars: r.stargazers_count,
    forks: r.forks_count,
    language: r.language,
    license: r.license?.spdx_id || null,
    topics: (r.topics || []).slice(0, 8),
    created_at: r.created_at,
    pushed_at: r.pushed_at,
    category: categorize(r),
    ...classifyTargets(r),
    source,
  };
}

// Search accepts many repo: qualifiers per query, which is far cheaper than one API call per repo.
async function lookupRepos(ids, add, src) {
  for (let i = 0; i < ids.length; i += 20) {
    const chunk = ids.slice(i, i + 20).map((id) => `repo:${id}`).join(" ");
    try {
      const data = await gh(`https://api.github.com/search/repositories?q=${encodeURIComponent(chunk)}&per_page=100`);
      data.items.filter((r) => r.stargazers_count >= MIN_STARS).forEach((r) => add(r, src));
    } catch (e) {
      console.error(`${src} batch ${i}: ${e.message}`);
    }
    if (i % 200 === 0) console.error(`${src} lookup ${i}/${ids.length}`);
    await sleep(TOKEN ? 2200 : 6500);
  }
}

async function main() {
  const found = new Map();
  const TRUSTED = /^(topic:|manual$|clawhub$)/;
  const add = (r, src) => {
    if (r.fork || r.archived || r.private) return;
    if (!TRUSTED.test(src) && !looksLikeSkill(r)) return;
    if (!found.has(r.full_name)) found.set(r.full_name, slim(r, src));
  };
  const keyOf = new Map(); // lowercased id -> id, since GitHub ids are case-insensitive
  const has = (id) => {
    if (keyOf.size !== found.size) for (const k of found.keys()) keyOf.set(k.toLowerCase(), k);
    return keyOf.get(id.toLowerCase());
  };

  if (REGISTRIES_ONLY) {
    const old = JSON.parse(await readFile("data/skills.json", "utf8")).skills;
    for (const s of old) {
      if ((s.origin || "github") !== "github") continue;
      const { also, ...rest } = s;
      found.set(s.id, { ...rest, origin: "github" });
    }
    console.error(`kept ${found.size} GitHub entries from data/skills.json`);
  }

  for (const query of REGISTRIES_ONLY ? [] : QUERIES) {
    for (let page = 1; page <= PER_QUERY_PAGES; page++) {
      let data;
      try {
        const q = encodeURIComponent(`${query} stars:>=${MIN_STARS} fork:false`);
        data = await gh(`https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=100&page=${page}`);
      } catch (e) {
        console.error(`${query} p${page}: ${e.message}`);
        break;
      }
      const before = found.size;
      data.items.forEach((r) => add(r, query.startsWith("topic:") ? query : "search"));
      console.error(`${query} p${page} → ${data.items.length} (+${found.size - before}, total ${found.size})`);
      await sleep(TOKEN ? 2200 : 6500);
      if (data.items.length < 100 || page * 100 >= data.total_count) break;
    }
  }

  // Awesome lists: pull GitHub links out of their READMEs, then look the repos up in batches via search.
  const linked = new Set();
  for (const list of REGISTRIES_ONLY ? [] : AWESOME_LISTS) {
    for (const branch of ["main", "master"]) {
      const res = await fetch(`https://raw.githubusercontent.com/${list}/${branch}/README.md`);
      if (!res.ok) continue;
      const md = await res.text();
      for (const m of md.matchAll(/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?=[)\s\/#"'>\]]|$)/g)) {
        const id = `${m[1]}/${m[2]}`;
        if (!/^(sponsors|topics|orgs|apps|features|marketplace|settings|login)$/i.test(m[1])) linked.add(id);
      }
      console.error(`awesome ${list}: ${linked.size} linked repos so far`);
      break;
    }
  }
  await lookupRepos([...linked].filter((id) => !has(id)), add, "awesome-list");

  // Code search (needs a token): repositories that ship a SKILL.md file.
  if (TOKEN && !REGISTRIES_ONLY) {
    for (let page = 1; page <= 5; page++) {
      try {
        const data = await gh(
          `https://api.github.com/search/code?q=${encodeURIComponent("filename:SKILL.md")}&per_page=100&page=${page}`,
        );
        const names = [...new Set(data.items.map((i) => i.repository.full_name))].filter((n) => !found.has(n));
        for (const n of names) {
          try {
            const r = await gh(`https://api.github.com/repos/${n}`);
            if (r.stargazers_count >= MIN_STARS) add(r, "code:SKILL.md");
          } catch {}
        }
        console.error(`code:SKILL.md p${page} (total ${found.size})`);
        await sleep(6500);
      } catch (e) {
        console.error(`code search stopped: ${e.message}`);
        break;
      }
    }
  }

  // Manually submitted repos (see AGENTS.md → "Submit a skill repo").
  try {
    const manual = JSON.parse(await readFile("data/manual.json", "utf8"));
    for (const id of manual.repos || []) {
      if (found.has(id)) continue;
      try {
        add(await gh(`https://api.github.com/repos/${id}`), "manual");
      } catch (e) {
        console.error(`manual ${id}: ${e.message}`);
      }
    }
  } catch {}

  // Other registries. Anything that lives in a GitHub repo is linked from its GitHub entry, not listed twice.
  const others = [];
  const link = (id, ref) => {
    const s = found.get(has(id));
    if (!s) return false;
    s.also = [...(s.also || []).filter((a) => a.origin !== ref.origin), ref];
    return true;
  };
  if (REGISTRIES.has("clawhub")) {
    try {
      const { hosted, github } = await fetchClawhub();
      await lookupRepos([...github.keys()].filter((id) => !has(id)), add, "clawhub");
      for (const [id, url] of github) link(id, { origin: "clawhub", url });
      others.push(...hosted);
    } catch (e) {
      console.error(`clawhub: ${e.message}`);
    }
  }
  if (REGISTRIES.has("npm")) {
    try {
      for (const p of await fetchNpm({ minWeekly: NPM_MIN_WEEKLY })) {
        const repo = githubRepoOf(p.repo_url);
        if (repo && link(repo, { origin: "npm", url: p.url, downloads: p.downloads })) continue;
        others.push(p);
      }
    } catch (e) {
      console.error(`npm: ${e.message}`);
    }
  }
  if (REGISTRIES.has("gitlab")) {
    try {
      const known = new Set();
      try {
        for (const s of JSON.parse(await readFile("data/skills.json", "utf8")).skills) if (s.origin === "gitlab") known.add(s.id);
      } catch {}
      others.push(...(await fetchGitlab({ known })));
    } catch (e) {
      console.error(`gitlab: ${e.message}`);
    }
  }

  // Keep the MAX_REPOS most-starred GitHub repos, plus every manually submitted repo whatever its stars:
  // a submission (AGENTS.md → "Submit a skill repo") is a request to be listed, not a ranking.
  let pinned = new Set();
  try {
    pinned = new Set((JSON.parse(await readFile("data/manual.json", "utf8")).repos || []).map((id) => id.toLowerCase()));
  } catch {}
  const byStars = [...found.values()].sort((a, b) => b.stars - a.stars);
  const ranked = [...byStars.slice(0, MAX_REPOS), ...byStars.slice(MAX_REPOS).filter((s) => pinned.has(s.id.toLowerCase()))];
  const skills = [...ranked, ...others].sort((a, b) => b.stars - a.stars || (b.downloads || 0) - (a.downloads || 0));
  // One repo per line: compact, but still diff-friendly.
  const body = skills.map((s) => "  " + JSON.stringify(s)).join(",\n");
  await writeFile(
    "data/skills.json",
    `{"generated_at":${JSON.stringify(new Date().toISOString())},"count":${skills.length},"skills":[\n${body}\n]}\n`,
  );
  const by = skills.reduce((m, s) => ((m[s.origin] = (m[s.origin] || 0) + 1), m), {});
  console.error(`wrote ${skills.length} skills`, by);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
