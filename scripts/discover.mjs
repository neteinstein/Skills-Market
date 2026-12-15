#!/usr/bin/env node
// Discovers open-source AI agent skill repositories across GitHub and writes data/skills.json.
// Works unauthenticated (slow, search-only) or with GITHUB_TOKEN (adds code search for SKILL.md files).
import { readFile, writeFile } from "node:fs/promises";

const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const PER_TOPIC_PAGES = Number(process.env.PAGES || 3); // 100 repos per page
const MIN_STARS = Number(process.env.MIN_STARS || 10);
const MAX_REPOS = Number(process.env.MAX_REPOS || 600);

const TOPICS = [
  "agent-skills",
  "claude-skills",
  "claude-code-skills",
  "claude-skill",
  "agent-skill",
  "skills-md",
  "codex-skills",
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

const CATEGORIES = [
  ["🧪 Science", /scien|biolog|chem|research|paper|arxiv|medic|genom/i],
  ["📣 Marketing", /marketing|seo|copywrit|growth|cro\b|ads\b|social media/i],
  ["🎨 Design", /design|ui\b|ux\b|figma|frontend|css|visual|diagram|slides|canvas/i],
  ["🔐 Security", /secur|pentest|vuln|ctf|threat|audit/i],
  ["📊 Data", /data|analytics|sql|spreadsheet|excel|csv|dashboard|chart/i],
  ["🧠 Memory", /memory|context|knowledge|notes|obsidian|rag\b/i],
  ["📝 Docs", /docs?\b|document|pdf|docx|writing|markdown|pptx/i],
  ["⚙️ DevOps", /devops|deploy|cloud|kubernetes|docker|infra|terraform|ci\b/i],
  ["🧰 Dev Workflow", /code|coding|develop|engineer|test|debug|refactor|git|review|tdd/i],
];

function categorize(repo) {
  const hay = `${repo.description || ""} ${(repo.topics || []).join(" ")} ${repo.name}`;
  for (const [cat, re] of CATEGORIES) if (re.test(hay)) return cat;
  return "✨ Misc";
}

function slim(r, source) {
  return {
    id: r.full_name,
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
    source,
  };
}

async function main() {
  const found = new Map();
  const add = (r, src) => {
    if (r.fork || r.archived || r.private) return;
    if (!found.has(r.full_name)) found.set(r.full_name, slim(r, src));
  };

  for (const topic of TOPICS) {
    for (let page = 1; page <= PER_TOPIC_PAGES; page++) {
      const q = encodeURIComponent(`topic:${topic} stars:>=${MIN_STARS}`);
      const data = await gh(
        `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=100&page=${page}`,
      );
      data.items.forEach((r) => add(r, `topic:${topic}`));
      console.error(`topic:${topic} p${page} → ${data.items.length} (total ${found.size})`);
      if (data.items.length < 100) break;
      await sleep(TOKEN ? 2500 : 7000);
    }
  }

  // Code search (needs a token): repositories that ship a SKILL.md file.
  if (TOKEN) {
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

  const skills = [...found.values()].sort((a, b) => b.stars - a.stars).slice(0, MAX_REPOS);
  await writeFile(
    "data/skills.json",
    JSON.stringify({ generated_at: new Date().toISOString(), count: skills.length, skills }, null, 1) + "\n",
  );
  console.error(`wrote ${skills.length} repos`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
