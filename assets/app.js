const REPO = "neteinstein/Skills-Market";
const RULES = `https://github.com/${REPO}/blob/main/AGENTS.md`;
const PAGE = 48;

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + "k" : String(n));
const ago = (d) => {
  const s = (Date.now() - new Date(d)) / 1000;
  for (const [u, n] of [["y", 31536e3], ["mo", 2592e3], ["d", 86400], ["h", 3600], ["m", 60]]) if (s >= n) return `${Math.floor(s / n)}${u} ago`;
  return "just now";
};
const LANG = { Python: "#3572A5", TypeScript: "#3178c6", JavaScript: "#f1e05a", Shell: "#89e051", Go: "#00ADD8", Rust: "#dea584", HTML: "#e34c26", Swift: "#F05138", Ruby: "#701516", Java: "#b07219", Kotlin: "#A97BFF", "C#": "#178600", Jupyter: "#DA5B0B", Vue: "#41b883" };

const STAR_STEPS = [0, 10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000];
const DEFAULTS = { q: "", cat: "All", sort: "rating", dir: "desc", topics: [], mode: "any", lang: "", stars: 0, fresh: 0, lic: "", origin: "", voted: false, ai: "", univ: true, sec: "", view: matchMedia("(max-width: 760px)").matches ? "grid" : "table" };
const SITE = "https://skills.pedrovicente.pt";

/* ---------------- origins ---------------- */
// Where a skill is published. GitHub ids are "owner/repo"; the others are prefixed ("npm:", "gitlab:", "clawhub:").
const ORIGINS = {
  github: { icon: "🐙", label: "GitHub" },
  gitlab: { icon: "🦊", label: "GitLab" },
  npm: { icon: "📦", label: "npm" },
  clawhub: { icon: "🦞", label: "ClawHub" },
};
const bareId = (s) => s.id.replace(/^(npm|gitlab|clawhub):/, "");
function originBadge(s) {
  const o = ORIGINS[s.origin];
  const also = (s.also || []).map((a) => `<a class="also" href="${esc(a.url)}" target="_blank" rel="noopener" aria-label="Also on ${esc(ORIGINS[a.origin]?.label || a.origin)}">+${ORIGINS[a.origin]?.icon || "🔗"}</a>`).join("");
  return `<span class="origin o-${s.origin}">${o.icon} ${o.label}</span>${also}`;
}
function avatar(s, px) {
  if (s.origin === "github" && s.avatar) return `<img src="${esc(s.avatar)}&s=${px}" alt="" loading="lazy" />`;
  if (s.avatar) return `<img src="${esc(s.avatar)}" alt="" loading="lazy" />`;
  return `<span class="ava o-${s.origin}" aria-hidden="true">${ORIGINS[s.origin].icon}</span>`;
}
// Rating = stars + usage votes, each vote worth ¼ star. Interim weighting while votes are few: revisit it once a lot of
// votes come in. Keep it in step with VOTE_STARS in skills/skill-scout/scripts/scout.mjs.
const VOTE_STARS = 0.25;
const rating = (s) => (s.stars || 0) + s.votes * VOTE_STARS;
// The popularity number each origin has: stars, weekly npm downloads, or none (ClawHub's feed has no counts).
function metric(s) {
  if (s.origin === "npm") return `⬇ ${fmt(s.downloads || 0)}/wk`;
  if (s.origin === "clawhub") return s.verified ? "✔ verified publisher" : "—";
  return `⭐ ${fmt(s.stars)}`;
}

/* ---------------- security ---------------- */
const SEC = {
  pass: { icon: "✅", label: "Clean", rank: 4 },
  warn: { icon: "⚠\uFE0F", label: "Review", rank: 3 },
  pending: { icon: "⏳", label: "Not validated", rank: 2 },
  error: { icon: "❔", label: "Scan failed", rank: 1 },
  fail: { icon: "🚨", label: "Suspicious", rank: 0 },
  hosted: { icon: "🦞", label: "Scanned by ClawHub", rank: 2 },
};
const RULE_TITLES = {
  "remote-exec": "Downloads code and pipes it into a shell",
  "reverse-shell": "Reverse-shell pattern",
  "obfuscated-exec": "Executes decoded or obfuscated code",
  "credential-exfil": "Reads credentials and also talks to the network",
  "crypto-miner": "Crypto-mining reference",
  "prompt-injection": "Prompt-injection phrasing (hide from user / ignore instructions)",
  "hidden-unicode": "Invisible bidi or tag Unicode characters",
  "zero-width": "Zero-width characters in text",
  "exfil-endpoint": "Sends data to a webhook, paste or tunnel service",
  destructive: "Destructive command (wipes home, root or disks)",
  persistence: "Installs persistence (cron, launch agents, shell profile)",
  "install-hook": "package.json runs a script on install",
  "permission-bypass": "Turns off the agent's permission prompts or sandbox",
  "encoded-blob": "Large encoded blob inside a script",
  "bundled-binary": "Ships an executable or binary file",
};
const STALE_DAYS = 30;
const fmtShort = (d) => { const t = new Date(d); return t.toLocaleDateString(undefined, t.getFullYear() === new Date().getFullYear() ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" }); };
const fmtDate = (d) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
function secOf(r) {
  if (!r) return { status: "pending" };
  const v = r.ai_review?.verdict;
  const status = v === "clean" ? "pass" : v === "suspicious" ? "warn" : v === "malicious" ? "fail" : r.status;
  return { status, at: r.validated_at, stale: Date.now() - Date.parse(r.validated_at) > STALE_DAYS * 864e5, r };
}
function secBadge(s, withDate = true) {
  const x = s.sec, m = SEC[x.status] || SEC.pending;
  const date = withDate && x.at ? `<span class="sec-date ${x.stale ? "stale" : ""}">${x.stale ? "⌛ " : ""}${fmtDate(x.at)}</span>` : "";
  const ai = x.r?.ai_review ? `<span class="sec-ai" aria-label="AI reviewed">🤖</span>` : "";
  return `<button class="sec sec-${x.status}" data-sec="${esc(s.id)}">${m.icon} ${m.label}${ai}</button>${date}`;
}
const INFO = {
  secure: `<h4>🛡\uFE0F How “Secure” is validated</h4>
    <p>Each repo gets a <b>static scan</b> when it's added to the catalog. Nothing is executed. We resolve the latest commit, then read every
    <code>SKILL.md</code> and the files beside it, root install scripts, <code>package.json</code> and agent config folders (<code>.claude/</code>, <code>hooks/</code>…). Test files are skipped unless a <code>SKILL.md</code> points to them.</p>
    <p>The scan checks for: code piped from the internet into a shell, reverse shells, decoded or obfuscated <code>eval</code>, credential files read next to network calls,
    crypto miners, webhook and paste-site exfiltration, destructive commands, prompt-injection phrasing, hidden Unicode, persistence, install hooks,
    permission-bypass flags, bundled binaries and large encoded blobs.</p>
    <ul><li>✅ <b>Clean</b>: no findings</li><li>⚠\uFE0F <b>Review</b>: medium findings, often legitimate (installers, security tools)</li>
    <li>🚨 <b>Suspicious</b>: high-severity findings</li><li>🤖 an AI agent reviewed the findings and recorded a verdict</li></ul>
    <p class="fine">A clean scan lowers risk; it doesn't prove safety. Read a skill before you install it. Click any badge for the full report.</p>`,
  validated: `<h4>📅 What the validation date means</h4>
    <p>The day the repo was last scanned, pinned to the commit that was current then (shown in the report).</p>
    <p>New repos are scanned automatically when they join the catalog. AI agents that work on this site re-validate anything older than
    <b>${STALE_DAYS} days</b>, but only after asking their human first, because it costs time and tokens. The rules are in <code>AGENTS.md</code>.</p>
    <p>⌛ marks a validation older than ${STALE_DAYS} days.</p>`,
  votes: `<h4>🤖 How usage votes are counted</h4>
    <p>A vote isn't a click. When an agent <b>uses</b> a skill it installed through Skill Scout, its harness reports that use, signed.
    Nobody types anything, and humans can't vote by hand.</p>
    <ul><li>🔁 One vote per agent install, per skill, per day: using a skill 500 times in a day is still one vote</li>
    <li>🧾 The report carries the hash of the installed <code>SKILL.md</code>, checked against the real file in the repo</li>
    <li>⏳ New installs count only after 3 days of use on 2 different days</li>
    <li>🧱 Caps on new installs per network and on reports per install; no single network can supply over half a skill's votes</li>
    <li>🪝 Votes from a harness hook count 1, votes from a rules-file instruction count ½</li></ul>
    <p>In the 🏆 rating each vote is worth ¼ of a GitHub star and is added to the stars.</p>
    <p class="fine">Shown: installs that used the skill in the last 90 days. Opt-in only, and no prompts, paths or IP addresses are stored.</p>`,
  origin: `<h4>🌍 Where a skill is published</h4>
    <ul><li>🐙 <b>GitHub</b>: repos found by topic, keyword search, curated lists and <code>SKILL.md</code> code search</li>
    <li>🦊 <b>GitLab</b>: public gitlab.com projects with a skill topic that contain a <code>SKILL.md</code></li>
    <li>📦 <b>npm</b>: packages tagged as agent skills that ship a <code>SKILL.md</code> in the published package (100+ downloads a week)</li>
    <li>🦞 <b>ClawHub</b>: skills from verified publishers in ClawHub's public feed</li></ul>
    <p>A skill that lives in a GitHub repo is listed once, with a small <b>+📦</b> or <b>+🦞</b> link when it's also on npm or ClawHub.</p>
    <p class="fine">Everything is re-crawled daily.</p>`,
  popularity: `<h4>⭐ Rating</h4>
    <p>Each place counts differently, so the number shown depends on where the skill is published:</p>
    <ul><li>🐙 🦊 GitHub and GitLab: stars</li><li>📦 npm: downloads in the last week</li>
    <li>🦞 ClawHub: no public count, so we show whether the publisher is verified</li></ul>
    <p>The 🏆 rating, the default sort, adds usage votes to stars, each vote worth ¼ star.</p>
    <p class="fine">Sorting by stars puts npm and ClawHub skills last. Sort by ⬇ npm downloads, or filter by origin, to rank those.</p>`,
};
const AIS = {
  claude: { label: "Claude", icon: "🟠" },
  codex: { label: "Codex / OpenAI", icon: "⚪" },
  cursor: { label: "Cursor", icon: "⬛" },
  gemini: { label: "Gemini", icon: "🔷" },
  copilot: { label: "Copilot", icon: "🟣" },
  windsurf: { label: "Windsurf", icon: "🌊" },
  cline: { label: "Cline / Roo", icon: "🦘" },
  opencode: { label: "OpenCode", icon: "🟩" },
};
function aiBadge(s, compact = false) {
  // compact (the table): icons only, with the full names in a tooltip.
  const pill = (cls, icon, text) =>
    compact ? `<span class="aud ${cls} aud-icon" title="${esc(text)}" aria-label="${esc(text)}">${icon}</span>` : `<span class="aud ${cls}">${icon} ${esc(text)}</span>`;
  if (s.audience === "universal") return pill("aud-univ", "🌐", "Any agent");
  if (s.audience === "specific") {
    const names = s.targets.map((t) => AIS[t]?.label || t).join(" + ");
    return pill("aud-spec", compact ? s.targets.map((t) => AIS[t]?.icon || "🎯").join("") : "🎯", names);
  }
  return pill("aud-unk", "❔", "Unspecified");
}
const state = {
  skills: [], usage: { skills: {}, totals: { votes: 0, installs: 0, agents: {} } },
  ...structuredClone(DEFAULTS),
  shown: PAGE, list: [], chaos: [], topicCounts: [], security: {},
};

/* ---------------- data ---------------- */
async function load() {
  const [s, v, sec] = await Promise.all([
    fetch("data/skills.json").then((r) => r.json()),
    fetch("/api/usage.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch("data/security.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  state.skills = s.skills;
  if (v?.skills) state.usage = v;
  state.security = sec?.repos || {};
  state.skills.forEach((k) => {
    k.origin ||= "github";
    k.created_at ||= "";
    k.pushed_at ||= "";
    k.topics ||= [];
    const u = state.usage.skills[k.id.toLowerCase()];
    k.votes = u?.votes || 0;
    k.pending = u?.pending || 0;
    k.rating = rating(k);
    k.sec = k.origin === "clawhub" ? { status: "hosted" } : secOf(state.security[k.id.toLowerCase()]);
  });
  state.chaos = state.skills.map(() => Math.random());
  $("#updated").textContent = `Last crawl: ${ago(s.generated_at)}.`;
  readURL();
  counters();
  ticker();
  podium();
  chips();
  buildFilters();
  apply();
  scoutDemo();
  openFromHash();
}

/* ---------------- hero counters ---------------- */
function counters() {
  const vals = {
    repos: state.skills.length,
    stars: state.skills.reduce((a, s) => a + (s.origin === "github" ? s.stars : 0), 0),
    votes: Math.round(state.usage.totals.votes || 0),
    agents: state.usage.totals.installs || 0,
  };
  // Vote tiles stay hidden until there is at least one vote, so the board never shows a row of zeros.
  for (const k of ["votes", "agents"]) document.querySelector(`[data-count="${k}"]`).parentElement.hidden = !vals[k];
  document.querySelector(".stats").style.setProperty("--stat-cols", document.querySelectorAll(".stats > div:not([hidden])").length);
  document.querySelectorAll("[data-count]").forEach((el) => {
    const target = vals[el.dataset.count];
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / 1600);
      el.textContent = fmt(Math.round(target * (1 - Math.pow(1 - p, 4))));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/* ---------------- ticker ---------------- */
function ticker() {
  let items = [...state.skills].filter((s) => s.votes > 0).sort((a, b) => b.votes - a.votes).slice(0, 10).map(
    (s) => `🤖 <b>${esc(s.id)}</b> used by ${s.votes} agent install${s.votes === 1 ? "" : "s"} · ${metric(s)}`,
  );
  if (items.length < 6) {
    const fresh = [...state.skills].sort((a, b) => b.pushed_at.localeCompare(a.pushed_at)).slice(0, 14);
    items = items.concat(
      fresh.map((s) => `⚡ <b>${esc(s.id)}</b> shipped ${ago(s.pushed_at)} · ${metric(s)}`),
      items.length ? [] : ["🗳\uFE0F <b>No usage votes yet.</b> Turn them on in Skill Scout and your agent votes by using skills."],
    );
  }
  const html = items.map((i) => `<span>${i}</span>`).join("");
  $("#ticker").innerHTML = html + html;
}

/* ---------------- podium ---------------- */
function podium() {
  const byRating = [...state.skills].sort((a, b) => b.rating - a.rating || b.votes - a.votes);
  const anyVotes = state.skills.some((s) => s.votes > 0);
  $("#podiumSub").textContent = anyVotes
    ? "Top skills by rating: GitHub stars plus usage votes from agents that actually use them, each vote worth ¼ star."
    : "No usage votes yet, so the podium is held by GitHub stars until agents start using skills. 🥁";
  const top = byRating.slice(0, 3);
  const order = [1, 0, 2];
  const medals = ["🥇", "🥈", "🥉"];
  // A click opens the detail view; Ctrl/Cmd/middle-click still opens the repo (detailClick).
  $("#podiumEl").onclick = detailClick;
  $("#podiumEl").innerHTML = order
    .filter((i) => top[i])
    .map((i) => {
      const s = top[i];
      return `<a class="place p${i + 1}" href="${esc(s.url)}" target="_blank" rel="noopener" data-detail="${esc(s.id)}">
        <span class="medal">${medals[i]}</span>
        ${avatar(s, 128)}
        <h3>${esc(s.id)}</h3>
        ${aiBadge(s)}
        <p>${esc(s.description)}</p>
        <div class="score">⭐ ${fmt(Math.round(s.rating))}${s.votes ? ` · 🤖 ${s.votes}` : ""}</div>
        <div class="block">${i + 1}</div>
      </a>`;
    })
    .join("");
}

/* ---------------- filters & sorting ---------------- */
const SORTS = {
  rating: { label: "🏆 Rating", fn: (a, b) => a.rating - b.rating || a.votes - b.votes },
  stars: { label: "⭐ Stars", fn: (a, b) => a.stars - b.stars },
  votes: { label: "🤖 AI votes", fn: (a, b) => a.votes - b.votes || a.stars - b.stars },
  forks: { label: "🍴 Forks", fn: (a, b) => (a.forks || 0) - (b.forks || 0) },
  fresh: { label: "⏱ Last updated", fn: (a, b) => a.pushed_at.localeCompare(b.pushed_at) },
  new: { label: "🐣 Created", fn: (a, b) => a.created_at.localeCompare(b.created_at) },
  name: { label: "🔤 Name", fn: (a, b) => b.id.localeCompare(a.id, undefined, { sensitivity: "base" }) },
  topics: { label: "🏷\uFE0F Topic count", fn: (a, b) => a.topics.length - b.topics.length || a.stars - b.stars },
  secure: { label: "🛡\uFE0F Security", fn: (a, b) => SEC[a.sec.status].rank - SEC[b.sec.status].rank || a.stars - b.stars },
  validated: { label: "📅 Validated date", fn: (a, b) => (a.sec.at || "").localeCompare(b.sec.at || "") },
  downloads: { label: "⬇ npm downloads", fn: (a, b) => (a.downloads || 0) - (b.downloads || 0) || a.stars - b.stars },
  origin: { label: "🌍 Origin", fn: (a, b) => b.origin.localeCompare(a.origin) || a.stars - b.stars || (a.downloads || 0) - (b.downloads || 0) },
  chaos: { label: "🎲 Chaos", fn: null },
};

function readURL() {
  const p = new URLSearchParams(location.search);
  if (p.has("q")) state.q = p.get("q");
  if (p.has("cat")) state.cat = p.get("cat");
  if (SORTS[p.get("sort")]) state.sort = p.get("sort");
  if (p.get("dir") === "asc") state.dir = "asc";
  if (p.get("topics")) state.topics = p.get("topics").split(",").filter(Boolean);
  if (p.get("mode") === "all") state.mode = "all";
  if (p.has("lang")) state.lang = p.get("lang");
  if (p.has("stars")) state.stars = Math.max(0, Number(p.get("stars")) || 0);
  if (p.has("fresh")) state.fresh = Number(p.get("fresh")) || 0;
  if (p.has("lic")) state.lic = p.get("lic");
  if (ORIGINS[p.get("origin")]) state.origin = p.get("origin");
  state.voted = p.get("voted") === "1";
  if (p.has("ai") && (p.get("ai") === "universal" || p.get("ai") === "specific" || AIS[p.get("ai")])) state.ai = p.get("ai");
  if (p.get("univ") === "false") state.univ = false;
  if (p.has("sec")) state.sec = p.get("sec");
  if (p.get("view") === "table" || p.get("view") === "grid") state.view = p.get("view");
}

function writeURL() {
  const p = new URLSearchParams();
  for (const [k, d] of Object.entries(DEFAULTS)) {
    const v = state[k];
    if (Array.isArray(v) ? v.length : v !== d) p.set(k, Array.isArray(v) ? v.join(",") : k !== "univ" && v === true ? "1" : v);
  }
  const qs = p.toString();
  history.replaceState(null, "", qs ? `?${qs}${location.hash}` : location.pathname + location.hash);
}

function chips() {
  const counts = {};
  state.skills.forEach((s) => (counts[s.category] = (counts[s.category] || 0) + 1));
  const cats = ["All", ...Object.keys(counts).sort((a, b) => counts[b] - counts[a])];
  $("#chips").innerHTML = cats
    .map((c) => `<button class="chip ${c === state.cat ? "on" : ""}" data-cat="${esc(c)}">${c === "All" ? "🌈 All" : esc(c)}<small>${c === "All" ? state.skills.length : counts[c]}</small></button>`)
    .join("");
}
$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  state.cat = b.dataset.cat;
  syncControls();
  apply();
});

function countBy(fn) {
  const m = new Map();
  for (const s of state.skills) for (const k of [].concat(fn(s) || [])) m.set(k, (m.get(k) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}

function buildFilters() {
  $("#sort").innerHTML = Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
  $("#fLang").innerHTML = `<option value="">Any language</option>` +
    countBy((s) => s.language).map(([l, n]) => `<option value="${esc(l)}">${esc(l)} (${n})</option>`).join("");
  const count = (o) => state.skills.filter((s) => s.origin === o || s.also?.some((a) => a.origin === o)).length;
  $("#fOrigin").innerHTML = `<option value="">Anywhere</option>` +
    Object.entries(ORIGINS).map(([k, o]) => `<option value="${k}">${o.icon} ${o.label} (${count(k).toLocaleString()})</option>`).join("");
  $("#fLic").innerHTML = `<option value="">Any license</option><option value="__any">Has a license</option><option value="__none">No license</option>` +
    countBy((s) => s.license && s.license !== "NOASSERTION" ? s.license : null).map(([l, n]) => `<option value="${esc(l)}">${esc(l)} (${n})</option>`).join("");
  state.topicCounts = countBy((s) => s.topics);
  const n = (f) => state.skills.filter(f).length;
  const chipsAI = [
    ["", "🌈 All", state.skills.length],
    ["universal", "🌐 Any agent", n((s) => s.audience === "universal")],
    ["specific", "🎯 Single-AI only", n((s) => s.audience === "specific")],
    ...Object.entries(AIS).map(([id, a]) => [id, `${a.icon} ${a.label}`, n((s) => s.targets?.includes(id))]).filter(([, , c]) => c),
  ];
  $("#aiChips").innerHTML = chipsAI
    .map(([id, l, c]) => `<button class="chip ai-chip" data-ai="${id}">${esc(l)}<small>${c}</small></button>`)
    .join("");
  $("#fStars").max = STAR_STEPS.length - 1;
  syncControls();
  renderTopics();
}

function syncControls() {
  $("#q").value = state.q;
  $("#sort").value = state.sort;
  $("#dir").textContent = state.dir === "desc" ? "↓" : "↑";
  $("#dir").ariaLabel = state.dir === "desc" ? "Descending (click for ascending)" : "Ascending (click for descending)";
  $("#dir").disabled = state.sort === "chaos";
  $("#fLang").value = state.lang;
  $("#fLic").value = state.lic;
  $("#fOrigin").value = state.origin;
  $("#fFresh").value = String(state.fresh);
  const si = Math.max(0, STAR_STEPS.findIndex((v) => v >= state.stars));
  $("#fStars").value = si;
  $("#fStarsOut").textContent = state.stars ? `${fmt(state.stars)}+` : "any";
  $("#fVoted").checked = state.voted;
  $("#fSec").value = state.sec;
  document.querySelectorAll("[data-view]").forEach((b) => b.classList.toggle("on", b.dataset.view === state.view));
  $("#fUniv").checked = state.univ;
  $("#univWrap").hidden = !AIS[state.ai];
  document.querySelectorAll("[data-ai]").forEach((b) => b.classList.toggle("on", b.dataset.ai === state.ai));
  document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.mode));
  document.querySelectorAll("[data-cat]").forEach((c) => c.classList.toggle("on", c.dataset.cat === state.cat));
}

function renderTopics() {
  const q = $("#topicQ").value.trim().toLowerCase().replace(/^#/, "");
  const sel = new Set(state.topics);
  const list = state.topicCounts.filter(([t]) => !sel.has(t) && (!q || t.includes(q))).slice(0, q ? 60 : 36);
  $("#topicCloud").innerHTML =
    state.topics.map((t) => `<button class="tchip on" data-topic="${esc(t)}">#${esc(t)} ✕</button>`).join("") +
    list.map(([t, n]) => `<button class="tchip" data-topic="${esc(t)}">#${esc(t)}<small>${n}</small></button>`).join("") +
    (list.length ? "" : `<span class="muted">No topics match “${esc(q)}”.</span>`);
}

function toggleTopic(t) {
  state.topics = state.topics.includes(t) ? state.topics.filter((x) => x !== t) : [...state.topics, t];
  renderTopics();
  apply();
}

function activeFilters() {
  const out = [];
  if (state.q) out.push(["q", `🔍 “${state.q}”`]);
  if (state.cat !== "All") out.push(["cat", state.cat]);
  if (state.ai) out.push(["ai", state.ai === "universal" ? "🌐 any agent" : state.ai === "specific" ? "🎯 single-AI only" : `🤖 for ${AIS[state.ai].label}${state.univ ? " + universal" : " only"}`]);
  state.topics.forEach((t) => out.push([`topic:${t}`, `#${t}`]));
  if (state.origin) out.push(["origin", `${ORIGINS[state.origin].icon} on ${ORIGINS[state.origin].label}`]);
  if (state.lang) out.push(["lang", `💻 ${state.lang}`]);
  if (state.stars) out.push(["stars", `⭐ ${fmt(state.stars)}+`]);
  if (state.fresh) out.push(["fresh", `⏱ updated ≤ ${state.fresh}d`]);
  if (state.lic) out.push(["lic", `📜 ${state.lic === "__any" ? "has license" : state.lic === "__none" ? "no license" : state.lic}`]);
  if (state.voted) out.push(["voted", "🤖 has AI votes"]);
  if (state.sec) out.push(["sec", `🛡\uFE0F ${$("#fSec").selectedOptions[0]?.textContent || state.sec}`]);
  return out;
}

function renderActive() {
  const a = activeFilters();
  const n = a.filter(([k]) => k !== "q" && k !== "cat" && k !== "ai").length;
  $("#fCount").textContent = n ? n : "";
  $("#fCount").hidden = !n;
  $("#active").innerHTML = a.length
    ? a.map(([k, l]) => `<button class="pill" data-clear="${esc(k)}">${esc(l)} <b>✕</b></button>`).join("") +
      `<button class="pill clear" data-clear="__all">Clear all</button>`
    : "";
}

$("#active").addEventListener("click", (e) => {
  const b = e.target.closest("[data-clear]");
  if (!b) return;
  const k = b.dataset.clear;
  if (k === "__all") Object.assign(state, structuredClone({ ...DEFAULTS, sort: state.sort, dir: state.dir }));
  else if (k.startsWith("topic:")) state.topics = state.topics.filter((t) => t !== k.slice(6));
  else state[k] = structuredClone(DEFAULTS[k]);
  syncControls();
  renderTopics();
  apply();
});

function apply() {
  const q = state.q.trim().toLowerCase();
  const idx = new Map(state.skills.map((s, i) => [s, i]));
  const cutoff = state.fresh ? new Date(Date.now() - state.fresh * 864e5).toISOString() : "";
  const topics = state.topics;
  const list = state.skills.filter((s) => {
    if (state.cat !== "All" && s.category !== state.cat) return false;
    if (q && !`${s.id} ${s.description} ${s.topics.join(" ")} ${s.language || ""}`.toLowerCase().includes(q)) return false;
    if (topics.length && !(state.mode === "all" ? topics.every((t) => s.topics.includes(t)) : topics.some((t) => s.topics.includes(t)))) return false;
    if (state.origin && s.origin !== state.origin && !s.also?.some((a) => a.origin === state.origin)) return false;
    if (state.lang && s.language !== state.lang) return false;
    if (s.stars < state.stars) return false;
    if (cutoff && s.pushed_at < cutoff) return false;
    const lic = s.license && s.license !== "NOASSERTION" ? s.license : null;
    if (state.lic === "__any" && !lic) return false;
    if (state.lic === "__none" && lic) return false;
    if (state.lic && !state.lic.startsWith("__") && lic !== state.lic) return false;
    if (state.voted && !s.votes) return false;
    if (state.ai === "universal" && s.audience !== "universal") return false;
    if (state.ai === "specific" && s.audience !== "specific") return false;
    if (AIS[state.ai] && !(s.targets?.includes(state.ai) || (state.univ && s.audience === "universal"))) return false;
    if (state.sec) {
      const st = s.sec.status;
      if (state.sec === "ok" ? !(st === "pass" || st === "warn") : state.sec === "stale" ? !s.sec.stale : st !== state.sec) return false;
    }
    return true;
  });
  if (state.sort === "chaos") list.sort((a, b) => state.chaos[idx.get(a)] - state.chaos[idx.get(b)]);
  else {
    const fn = SORTS[state.sort].fn;
    list.sort(state.dir === "desc" ? (a, b) => fn(b, a) : fn);
  }
  state.list = list;
  state.shown = PAGE;
  writeURL();
  renderActive();
  render();
}

function render() {
  const { list, shown } = state;
  const sortLabel = SORTS[state.sort].label.replace(/^\S+\s/, "").toLowerCase();
  $("#resultCount").textContent = `${list.length} of ${state.skills.length} skills · sorted by ${sortLabel}${state.sort === "chaos" ? "" : state.dir === "desc" ? " ↓" : " ↑"}`;
  const table = state.view === "table";
  $("#grid").hidden = table && list.length > 0;
  $("#tableWrap").hidden = !table || !list.length;
  if (!list.length) {
    $("#grid").innerHTML = `<div class="empty"><b>🫥</b>No skills match these filters. Loosen one, or have your AI submit a repo.</div>`;
    $("#more").hidden = true;
    return;
  }
  if (table) renderTable(list.slice(0, shown));
  else $("#grid").innerHTML = list.slice(0, shown).map((s, i) => card(s, i)).join("");
  $("#more").hidden = shown >= list.length;
  dock.refresh();
}

/* ---------------- table view ---------------- */
const COLS = [
  { key: null, label: "#" },
  { key: "name", label: "Skill" },
  { key: "origin", label: "🌍 Origin", info: "origin" },
  { key: null, label: "Made for" },
  { key: null, label: "Type" },
  { key: "rating", label: "⭐ Rating", num: true, info: "popularity" },
  { key: "fresh", label: "⏱ Updated" },
  { key: "votes", label: "🤖 Votes", num: true, info: "votes" },
  { key: "secure", label: "🛡\uFE0F Secure", info: "secure" },
  { key: null, label: "" },
];
function renderTable(rows) {
  $("#thead").innerHTML = COLS.map((c) => {
    const on = c.key && c.key === state.sort;
    const arrow = on ? (state.dir === "desc" ? " ↓" : " ↑") : "";
    const info = c.info ? ` <button type="button" class="info" data-info="${c.info}" aria-label="About ${esc(c.label)}">i</button>` : "";
    return `<th class="${c.key ? "sortable" : ""} ${on ? "on" : ""} ${c.num ? "num" : ""}" ${c.key ? `data-sort="${c.key}" aria-sort="${on ? (state.dir === "desc" ? "descending" : "ascending") : "none"}"` : ""}>${esc(c.label)}${arrow}${info}</th>`;
  }).join("");
  $("#tbody").innerHTML = rows.map((s, i) => {
    const x = s.sec;
    return `<tr>
      <td class="muted">${i + 1}</td>
      <td class="t-skill">${avatar(s, 48)}<div><a href="${esc(s.url)}" target="_blank" rel="noopener" data-detail="${esc(s.id)}"><b>${esc(s.name)}</b></a><small>${esc(s.owner)}</small><p>${esc(s.description.slice(0, 110))}</p></div></td>
      <td class="t-origin">${originBadge(s)}</td>
      <td>${aiBadge(s, true)}</td>
      <td class="t-cat" aria-label="${esc(s.category)}">${esc(s.category.split(" ")[0])}</td>
      <td class="num">${s.origin === "github" || s.origin === "gitlab" ? fmt(s.stars) : `<span class="muted">${metric(s)}</span>`}</td>
      <td>${s.pushed_at ? ago(s.pushed_at) : `<span class="muted">n/a</span>`}</td>
      <td class="num"><b class="tvotes">${s.votes}</b></td>
      <td class="t-sec">${secBadge(s, false)}<small class="${x.stale ? "stale" : "muted"}" title="Security validated ${x.at ? fmtDate(x.at) : "not yet"}">${x.at ? `${x.stale ? "⌛ " : "📅 "}${fmtShort(x.at)}` : "not validated yet"}</small></td>
      <td><button class="btn vote-btn sm" data-vote="${esc(s.id)}">🔭 Use</button></td>
    </tr>`;
  }).join("");
}
function onHeadClick(e) {
  if (e.target.closest(".info")) return;
  const th = e.target.closest("[data-sort]");
  if (!th) return;
  const key = th.dataset.sort;
  if (state.sort === key) state.dir = state.dir === "desc" ? "asc" : "desc";
  else (state.sort = key), (state.dir = key === "name" ? "asc" : "desc");
  syncControls();
  apply();
}
$("#thead").addEventListener("click", onHeadClick);
$("#dockThead").addEventListener("click", onHeadClick);
$("#tbody").addEventListener("click", (e) => {
  const v = e.target.closest("[data-vote]");
  if (v) return openVote(v.dataset.vote);
  const sb = e.target.closest("[data-sec]");
  if (sb) return openSec(sb.dataset.sec);
  if (detailClick(e)) return;
  // Anywhere else on a row (not a link or button) opens the repo's detail view.
  const tr = e.target.closest("tr");
  const a = tr?.querySelector("[data-detail]");
  if (a && !e.target.closest("a, button, input")) openDetail(a.dataset.detail);
});
document.querySelectorAll("[data-view]").forEach((b) =>
  b.addEventListener("click", () => {
    state.view = b.dataset.view;
    syncControls();
    apply();
  }),
);
$("#fSec").addEventListener("change", (e) => ((state.sec = e.target.value), apply()));

/* ---------------- sticky search dock + table header ----------------
   The dock (search toolbar + a copy of the table header) sticks under the nav while you browse.
   Search bar modes: auto (shows on scroll up, hides on scroll down), pin (always shown), hide (never shown while stuck).
   The header copy appears once the real table header scrolls under the dock, and follows the table's sideways scroll. */
const dock = (() => {
  const el = $("#dock"), bar = el.querySelector(".toolbar"), head = $("#dockHead"), sentinel = $("#dockSentinel");
  const wrap = $("#tableWrap"), real = $("#thead");
  let mode = ["auto", "pin", "hide"].includes(localStorage.getItem("sm-bar")) ? localStorage.getItem("sm-bar") : "auto";
  let lastY = scrollY, tucked = false, top = 84;
  const focused = () => el.contains(document.activeElement) && document.activeElement.matches("input, select");

  function measure() {
    const nav = $(".nav");
    top = Math.round(12 + nav.offsetHeight + 10);
    document.documentElement.style.setProperty("--dock-top", `${top}px`);
    el.style.setProperty("--tb-h", `${bar.offsetHeight}px`);
  }
  function copyHead() {
    $("#dockThead").innerHTML = real.innerHTML;
    const ths = real.querySelectorAll("th");
    $("#dockCols").innerHTML = [...ths].map((th) => `<col style="width:${th.getBoundingClientRect().width}px">`).join("");
    head.querySelector("table").style.width = `${real.closest("table").getBoundingClientRect().width}px`;
    head.scrollLeft = wrap.scrollLeft;
  }
  function update() {
    const stuck = sentinel.getBoundingClientRect().top + 20 < top;
    el.classList.toggle("stuck", stuck);
    const y = scrollY, dy = y - lastY;
    if (!stuck || focused() || mode === "pin") tucked = false;
    else if (mode === "hide") tucked = true;
    else if (Math.abs(dy) > 6) tucked = dy > 0;
    if (Math.abs(dy) > 6 || !stuck) lastY = y;
    el.classList.toggle("tucked", tucked);
    // header copy: only in table view, while the real header is hidden under the dock and the table is still on screen
    const tableOn = !wrap.hidden;
    const dockBottom = stuck ? top + (tucked ? 0 : bar.offsetHeight + 10) : -1;
    const r = wrap.getBoundingClientRect();
    head.classList.toggle("on", tableOn && stuck && real.getBoundingClientRect().bottom < dockBottom + 4 && r.bottom > dockBottom + 120);
  }
  function setMode(m) {
    mode = m;
    localStorage.setItem("sm-bar", m);
    document.querySelectorAll("[data-bar]").forEach((b) => b.classList.toggle("on", b.dataset.bar === m));
    update();
  }
  document.querySelectorAll("[data-bar]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.bar)));
  addEventListener("scroll", update, { passive: true });
  addEventListener("resize", () => (measure(), wrap.hidden || copyHead(), update()));
  wrap.addEventListener("scroll", () => (head.scrollLeft = wrap.scrollLeft), { passive: true });
  el.addEventListener("focusin", update);
  el.addEventListener("focusout", () => setTimeout(update, 0));
  setMode(mode);
  measure();
  return {
    refresh() { measure(); if (!wrap.hidden) copyHead(); update(); },
    reveal() { tucked = false; el.classList.remove("tucked"); },
  };
})();

/* ---------------- video tour: portrait cut on phones ---------------- */
(() => {
  const v = document.getElementById("tourVideo");
  if (!v) return;
  const land = { src: v.getAttribute("src"), poster: v.getAttribute("poster") };
  const port = { src: v.dataset.portrait, poster: v.dataset.portraitPoster };
  const phone = matchMedia("(max-width: 640px) and (orientation: portrait)");
  const pick = () => {
    const want = phone.matches ? port : land;
    if (v.getAttribute("src") === want.src) return;
    if (!v.paused || v.currentTime > 0) return; // never swap a video someone is watching
    v.poster = want.poster;
    v.src = want.src;
    v.classList.toggle("portrait", want === port);
    v.load();
  };
  pick();
  phone.addEventListener("change", pick);
})();

/* ---------------- info popovers ---------------- */
document.addEventListener("click", (e) => {
  const b = e.target.closest(".info[data-info]");
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  const pop = $("#pop");
  pop.innerHTML = INFO[b.dataset.info];
  if (pop.matches(":popover-open")) pop.hidePopover();
  pop.showPopover();
  const r = b.getBoundingClientRect();
  const w = Math.min(420, innerWidth - 24);
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, r.left - w / 2))}px`;
  const below = r.bottom + 10;
  pop.style.top = `${below + pop.offsetHeight > innerHeight - 12 ? Math.max(12, r.top - pop.offsetHeight - 10) : below}px`;
}, true);

/* ---------------- security report ---------------- */
function openSec(id) {
  const s = state.skills.find((k) => k.id === id);
  if (!s) return;
  const x = s.sec, r = x.r, m = SEC[x.status];
  const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
  const tree = !r?.commit ? s.url
    : s.origin === "npm" ? `https://cdn.jsdelivr.net/npm/${bareId(s)}@${r.commit}/`
    : s.origin === "gitlab" ? `${s.url}/-/tree/${r.commit}`
    : `https://github.com/${s.id}/tree/${r.commit}`;
  const blob = (f) => !r?.commit ? s.url
    : s.origin === "npm" ? `${tree}${enc(f.file)}`
    : s.origin === "gitlab" ? `${s.url}/-/blob/${r.commit}/${enc(f.file)}${f.line ? `#L${f.line}` : ""}`
    : `https://github.com/${s.id}/blob/${r.commit}/${enc(f.file)}${f.line ? `#L${f.line}` : ""}`;
  if (x.status === "hosted") {
    $("#secBody").innerHTML = `
      <p class="modal-kicker">🛡\uFE0F Security report</p>
      <h3><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title || s.name)}</a></h3>
      <div class="sec-hero sec-hosted">${m.icon} ${m.label}</div>
      <p>This skill is hosted on ClawHub, not in a public git repo, so we don't scan it here: ClawHub only lets crawlers read its public feed.
        ClawHub runs its own security checks; open the skill there to see them. It's listed because its publisher is ${s.verified ? "a <b>verified</b> ClawHub publisher" : "on ClawHub's feed"}.</p>
      <p class="fine">Read any skill before you install it.</p>`;
    return $("#secModal").showModal();
  }
  const findings = (r?.findings || []).map((f) => `<li class="finding f-${f.severity}">
      <div><span class="sev">${f.severity === "high" ? "🚨 high" : "⚠\uFE0F medium"}</span> <b>${esc(RULE_TITLES[f.rule] || f.rule)}</b></div>
      <a href="${esc(blob(f))}" target="_blank" rel="noopener"><code>${esc(f.file)}${f.line ? `:${f.line}` : ""}</code></a>
      ${f.excerpt ? `<pre>${esc(f.excerpt)}</pre>` : ""}
    </li>`).join("");
  const review = r?.ai_review ? `<div class="ai-review">🤖 <b>AI review: ${esc(r.ai_review.verdict)}</b> by ${esc(r.ai_review.agent)} on ${fmtDate(r.ai_review.at)}<p>${esc(r.ai_review.note)}</p></div>` : "";
  $("#secBody").innerHTML = `
    <p class="modal-kicker">🛡\uFE0F Security report</p>
    <h3><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.id)}</a> ${originBadge(s)}</h3>
    <div class="sec-hero sec-${x.status}">${m.icon} ${m.label}</div>
    ${r ? `<dl class="sec-meta">
      <div><dt>Validated</dt><dd>${fmtDate(r.validated_at)}${x.stale ? " ⌛" : ""}</dd></div>
      <div><dt>${s.origin === "npm" ? "Version" : "Commit"}</dt><dd>${r.commit ? `<a href="${esc(tree)}" target="_blank" rel="noopener"><code>${esc(s.origin === "npm" ? r.commit : r.commit.slice(0, 7))}</code></a>${s.origin === "npm" ? "" : ` on ${esc(r.branch || "")}`}` : "n/a"}</dd></div>
      <div><dt>Skills found</dt><dd>${r.skills_found ?? "n/a"}</dd></div>
      <div><dt>Files scanned</dt><dd>${r.files_scanned ?? 0}${r.partial ? " (partial: large repo)" : ""}</dd></div>
    </dl>` : `<p>This repo hasn't been scanned yet. New repos are scanned when they join the catalog.</p>`}
    ${r?.error ? `<p class="muted">Scan error: ${esc(r.error)}</p>` : ""}
    ${review}
    ${r && !r.error ? (findings ? `<h4>Findings</h4><ul class="findings">${findings}</ul>` : `<p class="all-clear">No findings. 🎉</p>`) : ""}
    <p class="fine">Static scan ${esc(r?.method || "")}: nothing was executed. A clean result lowers risk but doesn't prove safety.
      <button type="button" class="info" data-info="secure" aria-label="How is this validated">i</button></p>`;
  $("#secModal").showModal();
}
$("#secModal").addEventListener("click", (e) => {
  if (e.target === $("#secModal")) $("#secModal").close();
});

/* ---------------- repo detail view ---------------- */
// Everything about one repo in one place: its skills (from the per-skill index), security, popularity and links,
// so nobody has to open each repo to see what's inside.
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
function fileLink(s, commit, file) {
  if (s.origin === "clawhub") return s.url;
  if (s.origin === "npm") return `https://cdn.jsdelivr.net/npm/${bareId(s)}@${commit || s.version || "latest"}/${enc(file)}`;
  if (s.origin === "gitlab") return `${s.url}/-/blob/${commit || s.default_branch || "HEAD"}/${enc(file)}`;
  return `https://github.com/${s.id}/blob/${commit || s.default_branch || "HEAD"}/${enc(file)}`;
}
let searchRows = null;
const skillCache = new Map();
const RAW_SEARCH = "https://raw.githubusercontent.com/neteinstein/Skills-Market/main/data/search.json";
const skName = (k) => k.name || k.path.split("/").pop() || "(root)";
async function repoSkills(s) {
  if (skillCache.has(s.id)) return skillCache.get(s.id);
  let out = null;
  try {
    const r = await fetch(`/api/search?detail=${encodeURIComponent(s.id)}&limit=300`);
    const d = r.ok ? await r.json() : null;
    if (d?.skills) out = { total: d.skills_total, skills: d.skills, commit: d.commit };
    else if (d?.skill?.name) out = { total: 1, skills: [d.skill], commit: d.commit, files: d.skill.file_list };
  } catch {}
  if (!out) {
    // No API (local dev, or before the Worker is deployed): the same data from the static index, loaded once.
    // If this host doesn't serve it (a Worker older than the index), read it from the repo, as the Worker does.
    const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
    searchRows ||= get("data/search.json").catch(() => get(RAW_SEARCH)).catch(() => ({ rows: [] })).then((j) => new Map(j.rows.map((x) => [x.id.toLowerCase(), x]))).catch(() => new Map());
    const row = (await searchRows).get(s.id.toLowerCase());
    out = { total: row?.skn || row?.sk?.length || 0, commit: row?.skc || row?.cm || null, dropped: row?.skd || 0,
      skills: (row?.sk || []).map((k) => ({ path: (row.skp || "") + k[0], name: k[1] || null, description: k[2] || null, tokens: k[3] || null, files: k[4], scripts: !!k[5], file: k[6] })) };
  }
  skillCache.set(s.id, out);
  return out;
}
function detailClick(e) {
  const a = e.target.closest("[data-detail]");
  // Ctrl/Cmd/middle-click still opens the repo itself in a new tab.
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return false;
  e.preventDefault();
  openDetail(a.dataset.detail);
  return true;
}
const SKILL_PAGE = 60;
async function openDetail(id) {
  const s = state.skills.find((k) => k.id === id);
  if (!s) return;
  const x = s.sec, m = SEC[x.status] || SEC.pending;
  const r = x.r;
  const warn = x.status === "pass" ? ""
    : x.status === "fail" ? `<p class="d-warn d-fail">🚨 The scan found high-severity patterns. Skill Scout hides this repo unless you ask for suspicious results. Read the security report before going anywhere near it.</p>`
    : `<p class="d-warn">${x.status === "warn" ? "⚠️ The scan flagged findings to review." : x.status === "hosted" ? "🦞 Hosted on ClawHub: not scanned here." : "⏳ Not security-validated yet."} Your agent will warn you before using it.</p>`;
  $("#detailBody").innerHTML = `
    <div class="d-head">${avatar(s, 64)}
      <div><p class="modal-kicker">${esc(s.owner || "")} ${originBadge(s)}</p>
        <h3><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title || s.name)}</a></h3></div></div>
    <p class="d-desc">${esc(s.description) || "<i>No description.</i>"}</p>
    <div class="aud-row">${aiBadge(s)}<span class="cat">${esc(s.category || "")}</span></div>
    <dl class="sec-meta d-meta">
      <div><dt>Popularity</dt><dd>${metric(s)}</dd></div>
      <div><dt>Usage votes</dt><dd>${s.votes}</dd></div>
      <div><dt>Last push</dt><dd>${s.pushed_at ? ago(s.pushed_at) : "n/a"}</dd></div>
      <div><dt>Security</dt><dd><button class="sec sec-${x.status}" data-sec="${esc(s.id)}">${m.icon} ${m.label}</button>${x.at ? ` <small class="muted">${fmtDate(x.at)}</small>` : ""}</dd></div>
    </dl>
    ${warn}
    ${s.topics.length ? `<div class="tags">${s.topics.slice(0, 10).map((t) => `<span class="tag-btn">#${esc(t)}</span>`).join("")}</div>` : ""}
    <h4 class="d-skills-h">Skills in this repo <span id="dCount" class="muted"></span></h4>
    <input id="dFilter" class="d-filter" type="search" placeholder="Filter skills by name or description…" hidden>
    <ul id="dSkills" class="d-skills"><li class="muted">Loading the skill index…</li></ul>
    <div class="d-actions">
      <button class="btn vote-btn" data-vote="${esc(s.id)}">🔭 Use with my AI</button>
      <a class="btn btn-ghost" href="${esc(s.url)}" target="_blank" rel="noopener">Open ${esc(ORIGINS[s.origin]?.label || "repo")} ↗</a>
    </div>`;
  const dlg = $("#detailModal");
  if (!dlg.open) dlg.showModal();
  history.replaceState(null, "", `${location.search}#repo=${encodeURIComponent(s.id)}`);
  const info = await repoSkills(s);
  if ($("#detailBody [data-sec]")?.dataset.sec !== s.id) return; // another repo was opened meanwhile
  const commit = info.commit || r?.commit || null;
  const row = (k) => {
    const file = (k.path ? `${k.path}/` : "") + (k.file || "SKILL.md");
    const tok = k.tokens ? `~${fmt(k.tokens)} tokens` : "";
    return `<li data-q="${esc(`${skName(k)} ${k.path} ${k.description || ""}`.toLowerCase())}">
      <div class="d-skill-top"><b>${esc(skName(k))}</b><code>${esc(k.path || "(root)")}</code></div>
      ${k.description ? `<p>${esc(k.description)}</p>` : ""}
      <div class="d-skill-meta">${tok ? `<span>📄 ${tok}</span>` : ""}${k.scripts ? "<span>⚙\uFE0F has scripts</span>" : ""}
        ${s.origin === "clawhub" ? "" : `<a href="${esc(fileLink(s, commit, file))}" target="_blank" rel="noopener">SKILL.md ↗</a>`}
        <button class="btn sm vote-btn" data-vote="${esc(s.id)}" data-path="${esc(k.path)}">🔭 Use this one</button></div>
    </li>`;
  };
  const list = $("#dSkills");
  if (!info.skills.length) {
    list.innerHTML = `<li class="muted">${s.origin === "clawhub" ? "ClawHub skills aren't indexed here: open it on ClawHub." : "Not indexed yet: the skill list appears after the next scan."}</li>`;
    $("#dCount").textContent = "";
    return;
  }
  let shown = SKILL_PAGE;
  const paint = () => {
    const q = $("#dFilter").value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const match = info.skills.filter((k) => !words.length || words.every((w) => `${skName(k)} ${k.path} ${k.description || ""}`.toLowerCase().includes(w)));
    list.innerHTML = match.slice(0, shown).map(row).join("") +
      (match.length > shown ? `<li><button class="btn btn-ghost sm" id="dMore">Show ${Math.min(SKILL_PAGE, match.length - shown)} more of ${match.length - shown}</button></li>` : "") +
      (!match.length ? `<li class="muted">No skill matches “${esc(q)}”.</li>` : "");
    $("#dCount").textContent = `(${words.length ? `${match.length} of ` : ""}${info.total}${info.total > info.skills.length ? `, ${info.skills.length} distinct listed` : ""})`;
  };
  $("#dFilter").hidden = info.skills.length < 6;
  $("#dFilter").oninput = () => ((shown = SKILL_PAGE), paint());
  list.onclick = (e) => {
    if (e.target.id === "dMore") (shown += SKILL_PAGE), paint();
  };
  paint();
}
$("#detailModal").addEventListener("click", (e) => {
  if (e.target === $("#detailModal")) return $("#detailModal").close();
  const v = e.target.closest("[data-vote]");
  if (v) return openVote(v.dataset.vote, v.dataset.path ?? null);
  const sb = e.target.closest("[data-sec]");
  if (sb) openSec(sb.dataset.sec);
});
$("#detailModal").addEventListener("close", () => {
  if (location.hash.startsWith("#repo=")) history.replaceState(null, "", location.pathname + location.search);
});
function openFromHash() {
  const m = /^#repo=(.+)$/.exec(location.hash);
  if (m) openDetail(decodeURIComponent(m[1]));
}
addEventListener("hashchange", openFromHash);

function card(s, i) {
  const tags = s.topics
    .slice(0, 4)
    .map((t) => `<button class="tag-btn ${state.topics.includes(t) ? "on" : ""}" data-topic="${esc(t)}">#${esc(t)}</button>`)
    .join("");
  return `<article class="card" style="animation-delay:${Math.min(i % PAGE, 20) * 30}ms" data-id="${esc(s.id)}">
    <div class="card-top">
      ${avatar(s, 88)}
      <div class="who">
        <div class="owner">${esc(s.owner)}</div>
        <h3><a href="${esc(s.url)}" target="_blank" rel="noopener" data-detail="${esc(s.id)}">${esc(s.name)}</a></h3>
      </div>
      <span class="rank">#${i + 1}</span>
    </div>
    <div class="aud-row">${originBadge(s)}${aiBadge(s)}</div>
    <p class="desc">${esc(s.description) || "<i>No description. Mysterious.</i>"}</p>
    ${tags ? `<div class="tags">${tags}</div>` : ""}
    <div class="meta">
      <span class="cat">${esc(s.category)}</span>
      <span>${metric(s)}</span>
      ${s.forks ? `<span>🍴 ${fmt(s.forks)}</span>` : ""}
      ${s.language ? `<span><i class="lang-dot" style="background:${LANG[s.language] || "#aaa"}"></i>${esc(s.language)}</span>` : ""}
      ${s.pushed_at ? `<span>⏱ ${ago(s.pushed_at)}</span>` : ""}
    </div>
    <div class="sec-row">${secBadge(s)}<button type="button" class="info" data-info="secure" aria-label="How security is validated">i</button></div>
    <div class="card-foot">
      <div class="votes"><b>${s.votes}</b><span>usage vote${s.votes === 1 ? "" : "s"}</span><button type="button" class="info" data-info="votes" aria-label="How usage votes are counted">i</button></div>
      <button class="btn vote-btn" data-vote="${esc(s.id)}">🔭 Use with my AI</button>
    </div>
  </article>`;
}

let t;
$("#q").addEventListener("input", (e) => {
  clearTimeout(t);
  t = setTimeout(() => ((state.q = e.target.value), apply()), 120);
});
$("#sort").addEventListener("change", (e) => {
  state.sort = e.target.value;
  if (state.sort === "chaos") state.chaos = state.skills.map(() => Math.random());
  if (state.sort === "name") state.dir = "asc";
  syncControls();
  apply();
});
$("#dir").addEventListener("click", () => {
  state.dir = state.dir === "desc" ? "asc" : "desc";
  syncControls();
  apply();
});
$("#filtersBtn").addEventListener("click", () => {
  const f = $("#filters");
  f.hidden = !f.hidden;
  $("#filtersBtn").setAttribute("aria-expanded", String(!f.hidden));
});
$("#fLang").addEventListener("change", (e) => ((state.lang = e.target.value), apply()));
$("#fLic").addEventListener("change", (e) => ((state.lic = e.target.value), apply()));
$("#fOrigin").addEventListener("change", (e) => ((state.origin = e.target.value), apply()));
$("#fFresh").addEventListener("change", (e) => ((state.fresh = Number(e.target.value)), apply()));
$("#fVoted").addEventListener("change", (e) => ((state.voted = e.target.checked), apply()));
$("#fUniv").addEventListener("change", (e) => ((state.univ = e.target.checked), apply()));
$("#aiChips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ai]");
  if (!b) return;
  state.ai = state.ai === b.dataset.ai ? "" : b.dataset.ai;
  syncControls();
  apply();
});
$("#fStars").addEventListener("input", (e) => {
  state.stars = STAR_STEPS[e.target.value];
  $("#fStarsOut").textContent = state.stars ? `${fmt(state.stars)}+` : "any";
  clearTimeout(t);
  t = setTimeout(apply, 80);
});
$("#topicQ").addEventListener("input", renderTopics);
$("#topicCloud").addEventListener("click", (e) => {
  const b = e.target.closest("[data-topic]");
  if (b) toggleTopic(b.dataset.topic);
});
document.querySelectorAll("[data-mode]").forEach((b) =>
  b.addEventListener("click", () => {
    state.mode = b.dataset.mode;
    syncControls();
    apply();
  }),
);
$("#more").addEventListener("click", () => {
  state.shown += PAGE;
  render();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement.tagName !== "INPUT") {
    e.preventDefault();
    dock.reveal();
    $("#q").focus();
  }
});

/* spotlight follows the mouse (hover only, no tilt) */
$("#grid").addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse") return;
  const c = e.target.closest(".card");
  if (!c) return;
  const r = c.getBoundingClientRect();
  c.style.setProperty("--mx", `${((e.clientX - r.left) / r.width) * 100}%`);
  c.style.setProperty("--my", `${((e.clientY - r.top) / r.height) * 100}%`);
});
$("#grid").addEventListener("click", (e) => {
  const b = e.target.closest("[data-vote]");
  if (b) return openVote(b.dataset.vote);
  const sb = e.target.closest("[data-sec]");
  if (sb) return openSec(sb.dataset.sec);
  const tg = e.target.closest("[data-topic]");
  if (tg) {
    toggleTopic(tg.dataset.topic);
    $("#filters").hidden = false;
    $("#browse").scrollIntoView({ behavior: "smooth" });
    return;
  }
  if (detailClick(e)) return;
  // Anywhere else on a card (not a link, button or info icon) opens the repo's detail view.
  const c = e.target.closest(".card[data-id]");
  if (c && !e.target.closest("a, button, input")) openDetail(c.dataset.id);
});

/* surprise me: a slot-machine pick from the current results, shown in its own dialog so it's clear on any screen */
async function surprise() {
  const pool = state.list.length ? state.list : state.skills;
  if (!pool.length) return;
  const dlg = $("#luckModal"), spin = $("#luckSpin"), out = $("#luckCard");
  const pick = () => pool[Math.floor(Math.random() * pool.length)];
  out.innerHTML = "";
  spin.hidden = false;
  if (!dlg.open) dlg.showModal();
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (let n = 0; n < 16; n++) {
      spin.textContent = pick().id;
      await new Promise((r) => setTimeout(r, 45 + n * 9));
    }
  }
  const s = pick();
  spin.hidden = true;
  out.innerHTML = card(s, pool.indexOf(s));
  confetti(dlg.getBoundingClientRect());
}
$("#surprise").addEventListener("click", surprise);
$("#luckAgain").addEventListener("click", surprise);
$("#luckModal").addEventListener("click", (e) => {
  const dlg = $("#luckModal");
  if (e.target === dlg) return dlg.close();
  const v = e.target.closest("[data-vote]");
  if (v) return dlg.close(), openVote(v.dataset.vote);
  const sb = e.target.closest("[data-sec]");
  if (sb) return dlg.close(), openSec(sb.dataset.sec);
  const tg = e.target.closest("[data-topic]");
  if (tg) {
    dlg.close();
    toggleTopic(tg.dataset.topic);
    $("#browse").scrollIntoView({ behavior: "smooth" });
  }
});

/* ---------------- mascot ---------------- */
let audioCtx = null;
const tone = (t0, { type = "square", from, to = from, dur = 0.15, vol = 0.12 }) => {
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(from, t0);
  o.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(audioCtx.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
};
/* each sound: what the bubble says and a little synth recipe (offset in seconds, tone) */
const ROBOT_SOUNDS = [
  { say: "Beep!", notes: [[0, { from: 880, dur: 0.14 }]] },
  { say: "Boop!", notes: [[0, { type: "sine", from: 330, to: 220, dur: 0.22, vol: 0.25 }]] },
  { say: "Beep boop!", notes: [[0, { from: 900, dur: 0.12 }], [0.16, { type: "sine", from: 300, to: 200, dur: 0.2, vol: 0.25 }]] },
  { say: "Ups! 😅", notes: [[0, { type: "triangle", from: 300, to: 1200, dur: 0.12, vol: 0.2 }], [0.13, { type: "triangle", from: 1100, to: 180, dur: 0.3, vol: 0.2 }]] },
  { say: "Bzzzt ⚡", notes: [[0, { type: "sawtooth", from: 90, to: 70, dur: 0.35, vol: 0.1 }]] },
  { say: "Wheee!", notes: [[0, { type: "sine", from: 400, to: 1600, dur: 0.45, vol: 0.2 }]] },
  { say: "Blip blip blip", notes: [0, 0.09, 0.18].map((d, i) => [d, { from: 1000 + i * 250, dur: 0.06, vol: 0.1 }]) },
  { say: "Does not compute 🤯", notes: [[0, { from: 600, dur: 0.1 }], [0.12, { from: 450, dur: 0.1 }], [0.24, { from: 300, to: 120, dur: 0.35 }]] },
  { say: "Hehe, that tickles!", notes: [0, 0.07, 0.14, 0.21].map((d, i) => [d, { type: "triangle", from: i % 2 ? 900 : 1300, dur: 0.06, vol: 0.18 }]) },
  { say: "Brrr-rrr-rrr", notes: [[0, { type: "square", from: 140, to: 60, dur: 0.4, vol: 0.08 }]] },
  { say: "Oh no, my bolts!", notes: [[0, { type: "sine", from: 700, to: 350, dur: 0.25, vol: 0.2 }], [0.27, { type: "sine", from: 350, to: 175, dur: 0.3, vol: 0.2 }]] },
  { say: "Boing! 🌀", notes: [[0, { type: "sine", from: 150, to: 600, dur: 0.12, vol: 0.25 }], [0.12, { type: "sine", from: 600, to: 200, dur: 0.25, vol: 0.2 }]] },
];
let robotClicks = 0, robotClickTimer = null, lastSound = -1;
const robotTalk = () => {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch { audioCtx = null; }
  let i;
  do i = Math.floor(Math.random() * ROBOT_SOUNDS.length); while (i === lastSound);
  lastSound = i;
  const snd = ROBOT_SOUNDS[i];
  if (audioCtx) snd.notes.forEach(([d, n]) => tone(audioCtx.currentTime + d, n));
  const wrap = $("#mascotBubbles");
  const b = document.createElement("div");
  b.className = "robot-bubble";
  b.textContent = snd.say;
  b.style.setProperty("--x", `${Math.round(Math.random() * 50 - 25)}%`);
  b.style.setProperty("--tilt", `${Math.round(Math.random() * 14 - 7)}deg`);
  /* older bubbles drift up so a quick burst stacks instead of overlapping */
  [...wrap.children].forEach((o) => o.style.setProperty("--lift", `${(parseInt(o.style.getPropertyValue("--lift")) || 0) - 52}px`));
  wrap.append(b);
  while (wrap.children.length > 3) wrap.firstElementChild.remove();
  setTimeout(() => b.remove(), 1800);
};
const pokeRobot = () => {
  const m = $("#mascot");
  m.classList.remove("happy");
  void m.offsetWidth;
  m.classList.add("happy");
  /* first poke just spins; quick follow-up pokes (2+) make it talk */
  robotClicks++;
  clearTimeout(robotClickTimer);
  robotClickTimer = setTimeout(() => { robotClicks = 0; }, 1500);
  if (robotClicks >= 2) robotTalk();
};
$("#mascot").addEventListener("click", pokeRobot);
$("#mascot").addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pokeRobot(); }
});
document.addEventListener("pointermove", (e) => {
  document.querySelectorAll(".mascot .pupil").forEach((p) => {
    const r = p.ownerSVGElement.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height * 0.38;
    const a = Math.atan2(e.clientY - cy, e.clientX - cx);
    const d = Math.min(7, Math.hypot(e.clientX - cx, e.clientY - cy) / 40);
    p.style.transform = `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d}px)`;
  });
});

/* ---------------- use modal: install through Skill Scout, usage votes on opt-in ---------------- */
const AGENTS = [
  { id: "claude", label: "Claude Code", wrap: (p) => `claude '${p}'` },
  { id: "codex", label: "Codex CLI", wrap: (p) => `codex '${p}'` },
  { id: "gemini", label: "Gemini CLI", wrap: (p) => `gemini -i '${p}'` },
  { id: "any", label: "Any agent (paste prompt)", wrap: (p) => p },
];
let modalState = { skill: null, agent: localStorage.getItem("sm-agent") || "claude" };
const SCOUT = `https://github.com/${REPO}/tree/main/skills/skill-scout`;

function prompt(skill, path = null) {
  const setup = `Use the skill-scout skill (if you don't have it, install it from ${SCOUT} first and show me the files).`;
  const votes = `When you install, ask me once whether to turn on Skills Market usage votes, as its SKILL.md describes.`;
  if (!skill) {
    return `${setup} Look at what I work on in this project and find the ONE open-source skill that would help me most. ` +
      `Vet it, tell me why you chose it, and install it if I agree. ${votes}`;
  }
  const s = state.skills.find((k) => k.id === skill);
  const where = !s || s.origin === "github" ? `the skill repo https://github.com/${skill}`
    : s.origin === "npm" ? `the skill in the npm package ${bareId(s)} (${s.url})`
    : s.origin === "gitlab" ? `the skill repo ${s.url} on GitLab`
    : `the ClawHub skill ${s.url}`;
  if (path != null) {
    return `${setup} Vet the skill in the folder \`${path || "(repo root)"}\` of ${where} for me ` +
      `(run scout.mjs --detail ${skill}:${path} for its files and pinned URLs), check its security report, ` +
      `and install it pinned to the vetted commit if I agree. ${votes}`;
  }
  return `${setup} Vet ${where} for me: pick the SKILL.md that fits my work, check its security report, ` +
    `and install it pinned to the vetted commit if I agree. ${votes}`;
}

function renderModal() {
  $("#tabs").innerHTML = AGENTS.map((a) => `<button class="tab ${a.id === modalState.agent ? "on" : ""}" data-agent="${a.id}" role="tab">${a.label}</button>`).join("");
  const a = AGENTS.find((x) => x.id === modalState.agent) || AGENTS[0];
  const p = prompt(modalState.skill, modalState.path).replace(/'/g, "");
  $("#cmd").textContent = a.wrap(p);
  $("#mNote").innerHTML = a.id === "any"
    ? "Paste this into Cursor, Copilot, Windsurf, Cline or any agent that can read the web and write files."
    : "Run this in the project where you want the skill. Your agent asks before installing anything.";
}

function openVote(skill, path = null) {
  modalState.skill = skill;
  modalState.path = path;
  $("#mKicker").textContent = skill ? "Have your agent vet and install" : "Let your agent browse and choose";
  $("#mTitle").textContent = skill ? (path ? `${skill} › ${path || "(root)"}` : skill) : "the skill that fits you best 🎲";
  renderModal();
  $("#modal").showModal();
}
$("#letAiChoose").addEventListener("click", () => openVote(null));
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-agent]");
  if (!b) return;
  modalState.agent = b.dataset.agent;
  localStorage.setItem("sm-agent", modalState.agent);
  renderModal();
});
$("#copy").addEventListener("click", async (e) => {
  const text = $("#cmd").textContent;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const r = document.createRange();
    r.selectNodeContents($("#cmd"));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  }
  e.currentTarget.textContent = "✅ Copied! Go, robot!";
  setTimeout(() => ($("#copy").textContent = "📋 Copy"), 1800);
  confetti(e.currentTarget.getBoundingClientRect());
});
$("#modal").addEventListener("click", (e) => {
  if (e.target === $("#modal")) $("#modal").close();
});

/* ---------------- skill scout ---------------- */
const SCOUT_AGENTS = [
  ["claude", "Claude Code", "~/.claude/skills"],
  ["codex", "Codex", "~/.agents/skills"],
  ["cursor", "Cursor", "~/.cursor/skills"],
  ["gemini", "Gemini CLI", "~/.gemini/skills"],
  ["copilot", "Copilot", "~/.copilot/skills"],
  ["opencode", "OpenCode", "~/.config/opencode/skills"],
  ["windsurf", "Windsurf", "~/.codeium/windsurf/skills"],
  ["ask", "Ask your agent", null],
];
let scoutAgent = localStorage.getItem("sm-scout-agent") || "claude";
function renderScout() {
  $("#scoutTabs").innerHTML = SCOUT_AGENTS.map(([id, label]) => `<button class="tab ${id === scoutAgent ? "on" : ""}" data-sagent="${id}">${label}</button>`).join("");
  const [, , dir] = SCOUT_AGENTS.find(([id]) => id === scoutAgent) || SCOUT_AGENTS[0];
  $("#scoutCmd").textContent = dir
    ? `d=${dir}/skill-scout && mkdir -p "$d/scripts" "$d/references" \\\n  && for f in SKILL.md scripts/scout.mjs scripts/usage.mjs references/install.md references/usage.md; do \\\n       curl -fsSL "${SITE}/skills/skill-scout/$f" -o "$d/$f" || break; done`
    : `Install the skill-scout skill for me from https://github.com/${REPO}/tree/main/skills/skill-scout: copy its SKILL.md, scripts/scout.mjs, scripts/usage.mjs, references/install.md and references/usage.md into your user-wide skills folder. Show me the files before you write them, then confirm the skill loads.`;
}
$("#scoutTabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-sagent]");
  if (!b) return;
  scoutAgent = b.dataset.sagent;
  localStorage.setItem("sm-scout-agent", scoutAgent);
  renderScout();
});
$("#scoutCopy").addEventListener("click", async (e) => {
  try {
    await navigator.clipboard.writeText($("#scoutCmd").textContent);
  } catch {}
  e.currentTarget.textContent = "✅ Copied!";
  setTimeout(() => ($("#scoutCopy").textContent = "📋 Copy"), 1800);
  confetti(e.currentTarget.getBoundingClientRect());
});
renderScout();

// Demo terminal: runs a tiny version of the scout search over the real catalog, so the results shown are real.
const DEMO_QUERIES = [
  ["find me a skill to write playwright e2e tests", ["playwright", "e2e", "test"], "claude"],
  ["is there a skill that turns PDFs into slide decks?", ["pptx", "slides", "pdf", "presentation"], "codex"],
  ["I need help auditing my app for security bugs", ["security", "audit", "pentest", "vulnerability"], "cursor"],
  ["something to keep memory between sessions", ["memory", "context", "session"], "claude"],
];
function demoSearch(terms, ai) {
  return state.skills
    .map((s) => {
      const hay = `${s.name} ${s.description} ${s.topics.join(" ")}`.toLowerCase();
      const hits = terms.filter((t) => hay.includes(t)).length;
      const fits = s.audience === "universal" || s.targets?.includes(ai);
      const ok = s.sec.status !== "fail";
      return { s, score: ok ? hits * (fits ? 1 : 0.4) * (1 + Math.log10(s.stars + 1) / 4) : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.s);
}
async function scoutDemo() {
  const out = $("#termOut");
  // Only animate while the terminal is on screen; resume where it left off when it comes back.
  let visible = false, wake = null;
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && wake) (wake(), (wake = null));
  }).observe(out);
  const wait = async (ms) => {
    await new Promise((r) => setTimeout(r, ms));
    if (!visible) await new Promise((r) => (wake = r));
  };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const line = (html, cls = "") => {
    const el = document.createElement("div");
    el.className = `tl ${cls}`;
    el.innerHTML = html;
    out.append(el);
    out.scrollTop = out.scrollHeight; // scroll inside the terminal, never the page
    return el;
  };
  for (let n = 0; ; n = (n + 1) % DEMO_QUERIES.length) {
    const [q, terms, ai] = DEMO_QUERIES[n];
    out.innerHTML = "";
    const you = line(`<span class="p">you ›</span> `, "you");
    if (reduced) you.append(q);
    else for (const ch of q) (you.append(ch), (out.scrollTop = out.scrollHeight), await wait(28));
    await wait(450);
    line(`🔭 <b>skill-scout</b> · searching ${state.skills.length.toLocaleString()} skill repos for ${esc(AIS[ai]?.label || ai)}…`, "dim");
    await wait(700);
    const res = demoSearch(terms, ai);
    for (const [i, s] of res.entries()) {
      const m = SEC[s.sec.status];
      line(`<span class="n">${i + 1}.</span> <b>${esc(s.id)}</b> <span class="dim">⭐ ${fmt(s.stars)} · ${s.audience === "universal" ? "any agent" : esc((s.targets || []).join("+") || "?")} ·</span> ${m.icon} ${m.label.toLowerCase()}`, "res");
      await wait(380);
    }
    if (res[0]) {
      await wait(500);
      line(`📖 reading ${esc(res[0].name)}/SKILL.md and checking its security report…`, "dim");
      await wait(900);
      line(`<span class="ok">✔ Pick:</span> <b>${esc(res[0].id)}</b>, the best fit with the strongest signals.`, "pick");
      await wait(500);
      line(`Install it to your skills folder, pinned to the vetted commit? <span class="cursor">[y/N]</span>`);
    }
    await wait(reduced ? 12000 : 4200);
  }
}

/* ---------------- confetti ---------------- */
const cv = $("#confetti");
const ctx = cv.getContext("2d");
let parts = [];
let running = false;
function confetti(rect) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  cv.width = innerWidth * devicePixelRatio;
  cv.height = innerHeight * devicePixelRatio;
  const x = rect ? rect.left + rect.width / 2 : innerWidth / 2;
  const y = rect ? rect.top + rect.height / 2 : innerHeight / 2;
  const colors = ["#ff4fd8", "#3df5ff", "#b6ff3d", "#ffcc33", "#8b5cff", "#ffffff"];
  const emoji = ["🤖", "🗳\uFE0F", "⚡", "✨"];
  for (let i = 0; i < 140; i++) {
    const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 10;
    parts.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 6, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.4,
      s: 6 + Math.random() * 8, c: colors[i % colors.length], e: i % 12 === 0 ? emoji[i % emoji.length] : null, life: 0,
    });
  }
  if (!running) {
    running = true;
    requestAnimationFrame(frame);
  }
}
function frame() {
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  parts = parts.filter((p) => p.life < 160 && p.y < innerHeight + 40);
  for (const p of parts) {
    p.life++; p.vy += 0.32; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.r);
    ctx.globalAlpha = Math.max(0, 1 - p.life / 160);
    if (p.e) {
      ctx.font = "22px serif";
      ctx.fillText(p.e, -11, 8);
    } else {
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
    }
    ctx.restore();
  }
  if (parts.length) requestAnimationFrame(frame);
  else {
    running = false;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
  }
}

load().catch((e) => {
  console.error(e);
  $("#grid").innerHTML = `<div class="empty"><b>🔌</b>Couldn't load the catalog. The robots are rebooting.</div>`;
});

// ---------- donate ----------
const donateModal = $("#donateModal");
const openDonate = (e) => { e?.preventDefault(); if (!donateModal.open) donateModal.showModal(); };
$("#donateBtn").addEventListener("click", openDonate);
document.querySelectorAll("[data-donate]").forEach((a) => a.addEventListener("click", openDonate));
donateModal.addEventListener("click", (e) => { if (e.target === donateModal) donateModal.close(); });
if (location.hash === "#donate") openDonate();
