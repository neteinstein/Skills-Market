// Skill sources beyond GitHub: npm packages, GitLab projects and the ClawHub verified-publisher feed.
// Each fetcher returns plain records; discover.mjs merges them into data/skills.json.
//
// Ids: GitHub repos keep "owner/repo". Other origins are prefixed: "npm:<package>", "gitlab:<group/project>",
// "clawhub:<publisher>/<slug>". When a package or feed entry points at a GitHub repo, it is not listed twice:
// the GitHub entry gets an `also` link to the registry instead.
import { categorize, classifyTargets } from "./classify.mjs";

const UA = { "User-Agent": "skills-market-discovery" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GL = process.env.GITLAB_TOKEN ? { "PRIVATE-TOKEN": process.env.GITLAB_TOKEN } : {};

async function getJSON(url, { tries = 5, headers = {} } = {}) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, { headers: { ...UA, ...(url.startsWith("https://gitlab.com/") ? GL : {}), ...headers } });
    if ((res.status === 429 || res.status >= 500) && i < tries) {
      const wait = Number(res.headers.get("retry-after")) * 1000 || 5000 * (i + 1);
      if (wait > 120000) throw new Error(`${res.status} ${new URL(url).host}: rate limit resets in ${Math.round(wait / 60000)} min`);
      console.error(`${res.status} ${new URL(url).host}, waiting ${Math.round(wait / 1000)}s`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return { data: await res.json(), headers: res.headers };
  }
}

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

const SKILL_FILE = /(^|\/)SKILL\.md$/i;

/** "owner/repo" when a URL points at a GitHub repository, else null. */
export function githubRepoOf(url) {
  const m = String(url || "").match(/github\.com[/:]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/#?].*)?$/i);
  return m ? `${m[1]}/${m[2]}` : null;
}

function base(r) {
  return { category: categorize(r), ...classifyTargets(r) };
}

// ---------------------------------------------------------------- npm

export const NPM_KEYWORDS = [
  "agent-skills", "agent-skill", "claude-skills", "claude-skill", "claude-code-skills", "codex-skills", "skill-md",
];

/**
 * npm packages tagged with a skill keyword, with at least `minWeekly` downloads a week, that really ship a SKILL.md
 * (checked in the published tarball's file list on jsDelivr).
 */
export async function fetchNpm({ minWeekly = 100, max = 1500 } = {}) {
  const seen = new Map();
  for (const kw of NPM_KEYWORDS) {
    for (let from = 0; from < 5000; from += 250) {
      let data;
      try {
        ({ data } = await getJSON(`https://registry.npmjs.org/-/v1/search?text=keywords:${kw}&size=250&from=${from}`));
      } catch (e) {
        console.error(`npm ${kw}: ${e.message}`);
        break;
      }
      for (const o of data.objects) if (!seen.has(o.package.name)) seen.set(o.package.name, { o, kw });
      await sleep(1500);
      if (data.objects.length < 250) break;
    }
    console.error(`npm keywords:${kw} → ${seen.size} packages so far`);
  }
  const candidates = [...seen.values()]
    .filter(({ o }) => (o.downloads?.weekly || 0) >= minWeekly)
    .sort((a, b) => b.o.downloads.weekly - a.o.downloads.weekly)
    .slice(0, max);

  const out = [];
  await pool(candidates, 8, async ({ o, kw }) => {
    const p = o.package;
    let files;
    try {
      ({ data: { files } } = await getJSON(
        `https://data.jsdelivr.com/v1/packages/npm/${p.name}@${p.version}?structure=flat`, { tries: 2 }));
    } catch {
      return;
    }
    const skills = files.filter((f) => SKILL_FILE.test(f.name)).length;
    if (!skills) return;
    const r = { name: p.name, description: p.description || "", topics: (p.keywords || []).slice(0, 8) };
    out.push({
      id: `npm:${p.name}`,
      origin: "npm",
      name: p.name.replace(/^@[^/]+\//, ""),
      // Scope, else the GitHub owner, else a maintainer. The publisher is often a CI bot ("GitHub Actions").
      owner: p.name.startsWith("@") ? p.name.split("/")[0]
        : githubRepoOf(p.links?.repository)?.split("/")[0] || p.maintainers?.[0]?.username || p.publisher?.username || "",
      avatar: null,
      url: `https://www.npmjs.com/package/${p.name}`,
      repo_url: (p.links?.repository || "").replace(/^git\+/, "").replace(/\.git$/, "") || null,
      description: r.description.slice(0, 300),
      stars: 0,
      downloads: o.downloads.weekly,
      forks: 0,
      language: null,
      license: typeof p.license === "string" ? p.license : null,
      topics: r.topics,
      created_at: null,
      pushed_at: p.date || o.updated || null,
      version: p.version,
      skill_files: skills,
      ...base(r),
      source: `npm:keywords:${kw}`,
    });
  });
  console.error(`npm: ${out.length} packages ship a SKILL.md (of ${candidates.length} checked)`);
  return out;
}

// ---------------------------------------------------------------- GitLab

export const GITLAB_TOPICS = [
  "agent-skills", "agent-skill", "claude-skills", "claude-skill", "claude-code-skills", "skill-md", "skills-md",
  "codex-skills", "agentskills",
];

async function gitlabHasSkill(id) {
  for (let page = 1; page <= 10; page++) {
    const { data, headers } = await getJSON(
      `https://gitlab.com/api/v4/projects/${id}/repository/tree?recursive=true&per_page=100&page=${page}`, { tries: 2 });
    if (data.some((f) => f.type === "blob" && SKILL_FILE.test(f.path))) return true;
    if (!headers.get("x-next-page")) return false;
  }
  return false;
}

/**
 * Public gitlab.com projects with a skill topic and a SKILL.md in their default branch. `known` holds ids already in the
 * catalog: if GitLab rate-limits the SKILL.md check, those stay listed rather than dropping out for a day.
 */
export async function fetchGitlab({ minStars = 0, known = new Set() } = {}) {
  const seen = new Map();
  for (const topic of GITLAB_TOPICS) {
    for (let page = 1; page <= 10; page++) {
      let data, headers;
      try {
        ({ data, headers } = await getJSON(
          `https://gitlab.com/api/v4/projects?topic=${topic}&visibility=public&order_by=star_count&sort=desc&per_page=100&page=${page}`));
      } catch (e) {
        console.error(`gitlab ${topic}: ${e.message}`);
        break;
      }
      for (const p of data) if (!seen.has(p.id) && p.star_count >= minStars) seen.set(p.id, { p, topic });
      await sleep(700);
      if (!headers.get("x-next-page")) break;
    }
  }
  const out = [];
  await pool([...seen.values()], 4, async ({ p, topic }) => {
    if (p.forked_from_project || p.archived || p.empty_repo) return;
    try {
      if (!(await gitlabHasSkill(p.id))) return;
    } catch {
      if (!known.has(`gitlab:${p.path_with_namespace}`)) return;
    }
    const r = { name: p.name, description: p.description || "", topics: (p.topics || []).slice(0, 8) };
    out.push({
      id: `gitlab:${p.path_with_namespace}`,
      origin: "gitlab",
      name: p.path,
      owner: p.namespace?.full_path || p.path_with_namespace.split("/")[0],
      avatar: p.avatar_url || p.namespace?.avatar_url || null,
      url: p.web_url,
      description: r.description.replace(/\s+/g, " ").trim().slice(0, 300),
      stars: p.star_count,
      forks: p.forks_count || 0,
      language: null,
      license: null,
      topics: r.topics,
      created_at: p.created_at,
      pushed_at: p.last_activity_at,
      default_branch: p.default_branch,
      ...base(r),
      source: `gitlab:topic:${topic}`,
    });
  });
  console.error(`gitlab: ${out.length} projects ship a SKILL.md (of ${seen.size} tagged)`);
  return out;
}

// ---------------------------------------------------------------- ClawHub

/**
 * ClawHub's public feed of skills by verified publishers. ClawHub's robots.txt allows /v1/feeds/* and disallows
 * /api/, so the feed is the only thing read. Returns ClawHub-hosted skills, plus GitHub repos that ClawHub
 * entries install from (to be linked on, or added as, GitHub entries).
 */
export async function fetchClawhub() {
  const { data } = await getJSON("https://clawhub.ai/v1/feeds/skills");
  const hosted = [];
  const github = new Map(); // "owner/repo" -> ClawHub page URL
  for (const e of data.entries || []) {
    if (e.type !== "skill" || e.state !== "available") continue;
    const [scope, slug] = e.id.replace(/^@/, "").split("/");
    const url = `https://clawhub.ai/${scope}/skills/${slug}`;
    const gh = e.install?.candidates?.find((c) => c.sourceRef === "public-github" && c.github?.repo);
    if (gh) {
      if (!github.has(gh.github.repo)) github.set(gh.github.repo, url);
      continue;
    }
    const r = { name: slug, description: e.description || "", topics: [] };
    hosted.push({
      id: `clawhub:${scope}/${slug}`,
      origin: "clawhub",
      name: slug,
      title: e.title || slug,
      owner: e.publisher?.id || scope,
      avatar: null,
      url,
      description: r.description.replace(/\s+/g, " ").trim().slice(0, 300),
      stars: 0,
      forks: 0,
      language: null,
      license: null,
      topics: [],
      created_at: null,
      pushed_at: null,
      version: e.version,
      verified: e.publisher?.trust === "official",
      ...base(r),
      source: "clawhub:feed",
    });
  }
  console.error(`clawhub: ${hosted.length} hosted skills, ${github.size} GitHub repos`);
  return { hosted, github };
}
