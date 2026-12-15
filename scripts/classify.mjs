// Shared classification rules: category and target AI ("audience") for a repo.
// Used by discover.mjs while crawling and by enrich.mjs to re-tag data/skills.json without re-crawling.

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

// Which AI a skill is built for. Order = display order.
export const TARGETS = [
  ["claude", /claude|anthropic/i],
  ["codex", /codex|openai|chatgpt|\bgpt-?\d/i],
  ["cursor", /cursor/i],
  ["gemini", /gemini|antigravity/i],
  ["copilot", /copilot/i],
  ["windsurf", /windsurf/i],
  ["cline", /\bcline\b|roo-?code|roo code/i],
  ["opencode", /opencode/i],
];

const UNIVERSAL = /any (ai |coding )?agents?|all (ai |coding |major )?agents|every agent|most agents|agent[- ]agnostic|cross[- ]agent|cross[- ]platform|universal|tool[- ]agnostic|model[- ]agnostic|open agent skills|agent skills (standard|spec)|agentskills|\band more\b|\+ ?more|any llm|any model|open skill\.?md|skill\.md (format|standard|spec)/i;
const OPEN_STANDARD_TOPICS = new Set(["agent-skills", "agentskills", "agent-skill", "skills-md", "skill-md"]);

const hay = (r) => `${r.name || ""} ${r.description || ""} ${(r.topics || []).join(" ")}`;

export function categorize(r) {
  const h = hay(r);
  for (const [cat, re] of CATEGORIES) if (re.test(h)) return cat;
  return "✨ Misc";
}

// audience: "universal" (works with any agent), "specific" (1–2 named AIs), or "unspecified".
export function classifyTargets(r) {
  const h = hay(r);
  const targets = TARGETS.filter(([, re]) => re.test(h)).map(([id]) => id);
  let audience;
  if (UNIVERSAL.test(h) || targets.length >= 3) audience = "universal";
  else if (targets.length) audience = "specific";
  else if ((r.topics || []).some((t) => OPEN_STANDARD_TOPICS.has(t))) audience = "universal";
  else audience = "unspecified";
  return { targets, audience };
}

// Repos found by keyword search or awesome lists must look like skills themselves (topic hits already do).
export function looksLikeSkill(r) {
  return /skill/i.test(hay(r));
}
