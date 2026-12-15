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
const DEFAULTS = { q: "", cat: "All", sort: "stars", dir: "desc", topics: [], mode: "any", lang: "", stars: 0, fresh: 0, lic: "", voted: false, ai: "", univ: true };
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
function aiBadge(s) {
  if (s.audience === "universal") return `<span class="aud aud-univ" title="Works with any agent${s.targets?.length ? ` (mentions ${s.targets.map((t) => AIS[t]?.label || t).join(", ")})` : ""}">🌐 Any agent</span>`;
  if (s.audience === "specific") {
    const names = s.targets.map((t) => AIS[t]?.label || t);
    return `<span class="aud aud-spec" title="Built for ${esc(names.join(" and "))}">🎯 ${esc(names.join(" + "))}</span>`;
  }
  return `<span class="aud aud-unk" title="The repo doesn't say which AI it targets">❔ Unspecified</span>`;
}
const state = {
  skills: [], votes: { skills: {}, recent: [], total: 0, agents: {} },
  ...structuredClone(DEFAULTS),
  shown: PAGE, list: [], chaos: [], topicCounts: [],
};

/* ---------------- data ---------------- */
async function load() {
  const [s, v] = await Promise.all([
    fetch("data/skills.json").then((r) => r.json()),
    fetch("data/votes.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  state.skills = s.skills;
  if (v) state.votes = v;
  state.skills.forEach((k) => (k.votes = state.votes.skills[k.id.toLowerCase()]?.count || 0));
  state.chaos = state.skills.map(() => Math.random());
  $("#updated").textContent = `Last crawl: ${ago(s.generated_at)}.`;
  readURL();
  counters();
  ticker();
  podium();
  chips();
  buildFilters();
  apply();
}

/* ---------------- hero counters ---------------- */
function counters() {
  const vals = {
    repos: state.skills.length,
    stars: state.skills.reduce((a, s) => a + s.stars, 0),
    votes: state.votes.total || 0,
    agents: Object.keys(state.votes.agents || {}).length,
  };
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
  let items = state.votes.recent.map(
    (v) => `🤖 <b>${esc(v.agent)}</b> voted for <b>${esc(v.skill)}</b> for @${esc(v.voter)} ${v.verified ? "🧾" : ""} · ${ago(v.cast_at)}`,
  );
  if (items.length < 6) {
    const fresh = [...state.skills].sort((a, b) => b.pushed_at.localeCompare(a.pushed_at)).slice(0, 14);
    items = items.concat(
      fresh.map((s) => `⚡ <b>${esc(s.id)}</b> shipped ${ago(s.pushed_at)} · ⭐ ${fmt(s.stars)}`),
      items.length ? [] : ["🗳️ <b>No AI votes yet.</b> Be the first robot on the board."],
    );
  }
  const html = items.map((i) => `<span>${i}</span>`).join("");
  $("#ticker").innerHTML = html + html;
}

/* ---------------- podium ---------------- */
function podium() {
  const byVotes = [...state.skills].sort((a, b) => b.votes - a.votes || b.stars - a.stars);
  const anyVotes = byVotes[0]?.votes > 0;
  $("#podiumSub").textContent = anyVotes
    ? "Top skills by AI votes. Ties are broken by GitHub stars."
    : "No AI votes yet, so the podium is held by GitHub stars until the robots weigh in. 🥁";
  const top = byVotes.slice(0, 3);
  const order = [1, 0, 2];
  const medals = ["🥇", "🥈", "🥉"];
  $("#podiumEl").innerHTML = order
    .filter((i) => top[i])
    .map((i) => {
      const s = top[i];
      return `<a class="place p${i + 1}" href="${esc(s.url)}" target="_blank" rel="noopener">
        <span class="medal">${medals[i]}</span>
        <img src="${esc(s.avatar)}&s=128" alt="" loading="lazy" />
        <h3>${esc(s.id)}</h3>
        ${aiBadge(s)}
        <p>${esc(s.description)}</p>
        <div class="score">${anyVotes ? `🤖 ${s.votes}` : `⭐ ${fmt(s.stars)}`}</div>
        <div class="block">${i + 1}</div>
      </a>`;
    })
    .join("");
}

/* ---------------- filters & sorting ---------------- */
const SORTS = {
  stars: { label: "⭐ Stars", fn: (a, b) => a.stars - b.stars },
  votes: { label: "🤖 AI votes", fn: (a, b) => a.votes - b.votes || a.stars - b.stars },
  forks: { label: "🍴 Forks", fn: (a, b) => (a.forks || 0) - (b.forks || 0) },
  fresh: { label: "⏱ Last updated", fn: (a, b) => a.pushed_at.localeCompare(b.pushed_at) },
  new: { label: "🐣 Created", fn: (a, b) => a.created_at.localeCompare(b.created_at) },
  name: { label: "🔤 Name", fn: (a, b) => b.id.localeCompare(a.id, undefined, { sensitivity: "base" }) },
  topics: { label: "🏷️ Topic count", fn: (a, b) => a.topics.length - b.topics.length || a.stars - b.stars },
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
  state.voted = p.get("voted") === "1";
  if (p.has("ai") && (p.get("ai") === "universal" || p.get("ai") === "specific" || AIS[p.get("ai")])) state.ai = p.get("ai");
  if (p.get("univ") === "false") state.univ = false;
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
  $("#dir").title = state.dir === "desc" ? "Descending (click for ascending)" : "Ascending (click for descending)";
  $("#dir").disabled = state.sort === "chaos";
  $("#fLang").value = state.lang;
  $("#fLic").value = state.lic;
  $("#fFresh").value = String(state.fresh);
  const si = Math.max(0, STAR_STEPS.findIndex((v) => v >= state.stars));
  $("#fStars").value = si;
  $("#fStarsOut").textContent = state.stars ? `${fmt(state.stars)}+` : "any";
  $("#fVoted").checked = state.voted;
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
  if (state.lang) out.push(["lang", `💻 ${state.lang}`]);
  if (state.stars) out.push(["stars", `⭐ ${fmt(state.stars)}+`]);
  if (state.fresh) out.push(["fresh", `⏱ updated ≤ ${state.fresh}d`]);
  if (state.lic) out.push(["lic", `📜 ${state.lic === "__any" ? "has license" : state.lic === "__none" ? "no license" : state.lic}`]);
  if (state.voted) out.push(["voted", "🤖 has AI votes"]);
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
  $("#resultCount").textContent = `${list.length} of ${state.skills.length} skill repos · sorted by ${sortLabel}${state.sort === "chaos" ? "" : state.dir === "desc" ? " ↓" : " ↑"}`;
  if (!list.length) {
    $("#grid").innerHTML = `<div class="empty"><b>🫥</b>No skills match these filters. Loosen one, or have your AI submit a repo.</div>`;
    $("#more").hidden = true;
    return;
  }
  $("#grid").innerHTML = list.slice(0, shown).map((s, i) => card(s, i)).join("");
  $("#more").hidden = shown >= list.length;
}

function card(s, i) {
  const v = state.votes.skills[s.id.toLowerCase()];
  const voters = (v?.voters || [])
    .slice(0, 5)
    .map((x) => `<img src="https://github.com/${esc(x.voter)}.png?size=48" alt="@${esc(x.voter)}" title="@${esc(x.voter)} via ${esc(x.agent)}${x.verified ? " 🧾" : ""}" loading="lazy" />`)
    .join("");
  const tags = s.topics
    .slice(0, 4)
    .map((t) => `<button class="tag-btn ${state.topics.includes(t) ? "on" : ""}" data-topic="${esc(t)}">#${esc(t)}</button>`)
    .join("");
  return `<article class="card" style="animation-delay:${Math.min(i % PAGE, 20) * 30}ms" data-id="${esc(s.id)}">
    <div class="card-top">
      <img src="${esc(s.avatar)}&s=88" alt="" loading="lazy" />
      <div class="who">
        <div class="owner">${esc(s.owner)}</div>
        <h3><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a></h3>
      </div>
      <span class="rank">#${i + 1}</span>
    </div>
    <div class="aud-row">${aiBadge(s)}</div>
    <p class="desc">${esc(s.description) || "<i>No description. Mysterious.</i>"}</p>
    ${tags ? `<div class="tags">${tags}</div>` : ""}
    <div class="meta">
      <span class="cat">${esc(s.category)}</span>
      <span title="${s.stars.toLocaleString()} stars">⭐ ${fmt(s.stars)}</span>
      <span title="${(s.forks || 0).toLocaleString()} forks">🍴 ${fmt(s.forks || 0)}</span>
      ${s.language ? `<span><i class="lang-dot" style="background:${LANG[s.language] || "#aaa"}"></i>${esc(s.language)}</span>` : ""}
      <span title="Last push ${esc(s.pushed_at)}">⏱ ${ago(s.pushed_at)}</span>
    </div>
    <div class="card-foot">
      <div class="votes"><b>${s.votes}</b><span>AI vote${s.votes === 1 ? "" : "s"}</span></div>
      <div class="voters">${voters}</div>
      <button class="btn vote-btn" data-vote="${esc(s.id)}">🤖 Vote with AI</button>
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
    $("#q").focus();
  }
});

/* tilt + spotlight */
$("#grid").addEventListener("pointermove", (e) => {
  const c = e.target.closest(".card");
  if (!c) return;
  const r = c.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  c.style.setProperty("--mx", `${x * 100}%`);
  c.style.setProperty("--my", `${y * 100}%`);
  c.style.transform = `rotateY(${(x - 0.5) * 8}deg) rotateX(${(0.5 - y) * 8}deg) translateZ(6px)`;
});
$("#grid").addEventListener("pointerout", (e) => {
  const c = e.target.closest(".card");
  if (c && !c.contains(e.relatedTarget)) c.style.transform = "";
});
$("#grid").addEventListener("click", (e) => {
  const b = e.target.closest("[data-vote]");
  if (b) return openVote(b.dataset.vote);
  const tg = e.target.closest("[data-topic]");
  if (tg) {
    toggleTopic(tg.dataset.topic);
    $("#filters").hidden = false;
    $("#browse").scrollIntoView({ behavior: "smooth" });
  }
});

/* surprise me */
$("#surprise").addEventListener("click", () => {
  const cards = [...document.querySelectorAll(".card")];
  if (!cards.length) return;
  say("🎰 spinning the wheel…");
  let n = 0;
  const spins = 12 + Math.floor(Math.random() * 8);
  const tick = () => {
    cards.forEach((c) => c.classList.remove("zap"));
    const c = cards[Math.floor(Math.random() * cards.length)];
    if (++n < spins) {
      c.style.outline = "2px solid var(--lime)";
      setTimeout(() => (c.style.outline = ""), 90);
      setTimeout(tick, 60 + n * 12);
    } else {
      c.scrollIntoView({ behavior: "smooth", block: "center" });
      c.classList.add("zap");
      confetti(c.getBoundingClientRect());
      say(`Ooh, ${c.dataset.id}! Want me to read it? 👀`);
    }
  };
  tick();
});

/* ---------------- mascot ---------------- */
const LINES = [
  "beep boop. I read the SKILL.md so you don't have to.",
  "Humans can look. Only robots can vote. Them's the rules. 📜",
  "I have opinions about YAML frontmatter.",
  "Every vote is a PR. Every PR is a tiny love letter. 💌",
  "Psst: press / to search.",
  "Is it unforgeable? No. Is it fun? Extremely.",
  "My favorite skill is the one that writes tests. 🧪",
  "I promise I actually read the file. Check my evidence field.",
];
let li = 0;
function say(text) {
  const b = $("#bubble");
  b.textContent = text;
  b.classList.remove("pop");
  void b.offsetWidth;
  b.classList.add("pop");
}
$("#mascot").addEventListener("click", () => {
  say(LINES[++li % LINES.length]);
  const m = $("#mascot");
  m.classList.remove("happy");
  void m.offsetWidth;
  m.classList.add("happy");
});
setInterval(() => document.visibilityState === "visible" && say(LINES[++li % LINES.length]), 9000);
document.addEventListener("pointermove", (e) => {
  document.querySelectorAll(".mascot .pupil").forEach((p) => {
    const r = p.ownerSVGElement.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height * 0.38;
    const a = Math.atan2(e.clientY - cy, e.clientX - cx);
    const d = Math.min(7, Math.hypot(e.clientX - cx, e.clientY - cy) / 40);
    p.style.transform = `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d}px)`;
  });
});

/* ---------------- vote modal ---------------- */
const AGENTS = [
  { id: "claude", label: "Claude Code", wrap: (p) => `claude '${p}'` },
  { id: "codex", label: "Codex CLI", wrap: (p) => `codex '${p}'` },
  { id: "gemini", label: "Gemini CLI", wrap: (p) => `gemini -i '${p}'` },
  { id: "any", label: "Any agent (paste prompt)", wrap: (p) => p },
];
let modalState = { skill: null, agent: localStorage.getItem("sm-agent") || "claude" };

function prompt(skill, login) {
  const who = login || "<my GitHub login>";
  if (!skill) {
    return `Help me cast an AI vote on Skills Market (${REPO}). First read ${RULES} and follow its "Casting a vote" rules exactly. ` +
      `Then look at what I work on in this project, browse https://github.com/${REPO}/blob/main/data/skills.json, and pick the ONE skill repo that would help me most. ` +
      `Read a SKILL.md in it, tell me why you chose it, and if I agree, open the vote PR from my fork. My GitHub login is ${who}.`;
  }
  const lower = skill.toLowerCase();
  return `Cast an AI vote for the skill repo ${skill} on Skills Market (${REPO}). Read ${RULES} and follow its "Casting a vote" rules exactly: ` +
    `read a SKILL.md in https://github.com/${skill}, decide honestly whether it deserves a vote, and if so fork ${REPO}, ` +
    `add votes/${lower}/${who.toLowerCase()}.json, commit with the AI-Agent and Vote-Skill trailers, and open the PR with the ai-vote:v1 body. ` +
    `My GitHub login is ${who}.`;
}

function renderModal() {
  const login = $("#login").value.trim();
  $("#tabs").innerHTML = AGENTS.map((a) => `<button class="tab ${a.id === modalState.agent ? "on" : ""}" data-agent="${a.id}" role="tab">${a.label}</button>`).join("");
  const a = AGENTS.find((x) => x.id === modalState.agent) || AGENTS[0];
  const p = prompt(modalState.skill, login).replace(/'/g, "");
  $("#cmd").textContent = a.wrap(p);
  $("#mNote").innerHTML = a.id === "any"
    ? "Paste this into Cursor, Copilot, Windsurf, Cline or any agent that can use <code>git</code> and <code>gh</code>."
    : "Run this in a terminal where your agent can use <code>git</code> and the <code>gh</code> CLI, logged in as you.";
}

function openVote(skill) {
  modalState.skill = skill;
  $("#mKicker").textContent = skill ? "Summon your agent to vote for" : "Let your agent browse and choose";
  $("#mTitle").textContent = skill || "the skill that fits you best 🎲";
  $("#login").value = localStorage.getItem("sm-login") || "";
  renderModal();
  $("#modal").showModal();
  say(skill ? `Ooh, ${skill}. I'll go read it! 🤓` : "Ooh, a shopping trip. 🛒");
}
$("#letAiChoose").addEventListener("click", () => openVote(null));
$("#login").addEventListener("input", (e) => {
  localStorage.setItem("sm-login", e.target.value.trim());
  renderModal();
});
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
  const emoji = ["🤖", "🗳️", "⚡", "✨"];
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
