// Usage votes: every time an agent uses a skill installed through Skill Scout, its harness reports it here.
// One vote = one install using one skill on one UTC day. Counting rules (see AGENTS.md "Usage votes"):
//   - installs register with a proof-of-work and sign every report with an HMAC key derived from a server secret
//   - the reported SKILL.md hash must match the real file in the repo at the reported commit
//   - probation: an install counts once it is PROBATION_DAYS old and has reported on MIN_ACTIVE_DAYS different days
//   - caps: NEW_INSTALLS_PER_NET per network per day, REPORTS_PER_INSTALL per install per day
//   - damping: no single network (ASN) may supply more than half of a skill's votes
// No IP address is stored: rate limits use a hash of the network prefix salted with the server secret and the day.
// Pure logic: the Worker passes in env.USAGE_DB (D1), env.USAGE_SECRET, a fetch function and the clock.

export const RULES = {
  POW_BITS: 20, // ~1M SHA-256 hashes, about 1-2 s on a laptop
  CHALLENGE_TTL_S: 600,
  REPORT_SKEW_S: 600,
  PROBATION_DAYS: 3,
  MIN_ACTIVE_DAYS: 2,
  WINDOW_DAYS: 90,
  NEW_INSTALLS_PER_NET: 3,
  REPORTS_PER_INSTALL: 200,
  RULE_WEIGHT: 0.5, // reports from an instruction in a rules file, not from a harness hook
  MAX_ASN_SHARE: 0.5,
};

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS installs (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, agent TEXT NOT NULL,
  days_seen INTEGER NOT NULL DEFAULT 0, last_day TEXT, challenge TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS uses (install_id TEXT NOT NULL, skill_id TEXT NOT NULL, day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL, agent TEXT NOT NULL, asn INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (install_id, skill_id, day));
CREATE INDEX IF NOT EXISTS uses_day ON uses(day);
CREATE TABLE IF NOT EXISTS skill_hashes (skill_id TEXT NOT NULL, commit_sha TEXT NOT NULL, path TEXT NOT NULL,
  sha TEXT NOT NULL, PRIMARY KEY (skill_id, commit_sha, path));
CREATE TABLE IF NOT EXISTS rate (bucket TEXT PRIMARY KEY, day TEXT NOT NULL, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS frozen_skills (skill_id TEXT PRIMARY KEY, reason TEXT, at INTEGER);
`;

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (data) => hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
export async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const safeEqual = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
export const leadingZeroBits = (hexStr) => {
  let bits = 0;
  for (const c of hexStr) {
    const v = parseInt(c, 16);
    if (v === 0) { bits += 4; continue; }
    return bits + Math.clz32(v) - 28;
  }
  return bits;
};
export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const installSecret = (secret, id) => hmac(secret, `install:${id}`);

const AGENT = /^[a-z0-9][a-z0-9-]{1,30}$/;
// Skill ids: GitHub "owner/repo", "npm:<package>" (pinned to a version) or "gitlab:<group/…/project>" (pinned to a commit).
// ClawHub-hosted skills can't vote: their files can't be fetched to check the hash.
const REPO = /^(?:[\w.-]{1,100}\/[\w.-]{1,100}|npm:(?:@[a-z0-9][\w.-]{0,100}\/)?[a-z0-9][\w.-]{0,213}|gitlab:[\w.-]{1,100}(?:\/[\w.-]{1,100}){1,5})$/i;
const COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][\w.-]{1,60})?$/;
const commitOk = (skill, commit) => (skill.startsWith("npm:") ? VERSION : COMMIT).test(commit || "");

/** Where the real SKILL.md lives for a skill id, at an exact commit or version. */
export function skillFileUrl(skill, commit, path) {
  const file = `${path ? path + "/" : ""}SKILL.md`;
  if (skill.startsWith("npm:")) return `https://cdn.jsdelivr.net/npm/${skill.slice(4)}@${commit}/${file}`;
  if (skill.startsWith("gitlab:")) {
    return `https://gitlab.com/api/v4/projects/${encodeURIComponent(skill.slice(7))}/repository/files/${encodeURIComponent(file)}/raw?ref=${commit}`;
  }
  return `https://raw.githubusercontent.com/${skill}/${commit}/${file}`;
}
const SKILL_PATH = /^(?:[\w.-]+(?:\/[\w.-]+)*)?$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

// Rate-limit network bucket: /24 for IPv4, /48 for IPv6, hashed with the secret and the day.
async function netBucket(secret, ip, day) {
  const prefix = ip.includes(":") ? ip.split(":").slice(0, 3).join(":") : ip.split(".").slice(0, 3).join(".");
  return (await hmac(secret, `net:${day}:${prefix}`)).slice(0, 32);
}
async function bump(db, bucket, day, limit) {
  const row = await db.prepare(
    "INSERT INTO rate (bucket, day, n) VALUES (?1, ?2, 1) ON CONFLICT(bucket) DO UPDATE SET n = n + 1 RETURNING n",
  ).bind(bucket, day).first();
  return row.n <= limit;
}

export async function challenge(ctx) {
  const ts = Math.floor(ctx.now / 1000);
  const body = `${ts}.${randomHex(12)}`;
  return { challenge: `${body}.${(await hmac(ctx.secret, `challenge:${body}`)).slice(0, 32)}`, bits: RULES.POW_BITS };
}

export async function register(ctx, input) {
  const { challenge: c, nonce, agent } = input || {};
  if (typeof c !== "string" || typeof nonce !== "string" || nonce.length > 64) fail(400, "challenge and nonce required");
  if (!AGENT.test(agent || "")) fail(400, "agent must be a short slug like claude-code");
  const [ts, rand, sig] = c.split(".");
  if (!ts || !rand || !sig || !safeEqual(sig, (await hmac(ctx.secret, `challenge:${ts}.${rand}`)).slice(0, 32))) fail(400, "bad challenge");
  if (ctx.now / 1000 - Number(ts) > RULES.CHALLENGE_TTL_S) fail(400, "challenge expired");
  if (leadingZeroBits(await sha256(`${c}.${nonce}`)) < RULES.POW_BITS) fail(400, "proof of work too weak");

  const day = dayOf(ctx.now);
  await ctx.db.prepare("DELETE FROM rate WHERE day < ?1").bind(dayOf(ctx.now - 7 * 864e5)).run();
  if (!(await bump(ctx.db, `net:${await netBucket(ctx.secret, ctx.ip || "0.0.0.0", day)}`, day, RULES.NEW_INSTALLS_PER_NET))) {
    fail(429, "too many new installs from this network today");
  }
  const id = randomHex(16);
  try {
    await ctx.db.prepare("INSERT INTO installs (id, created_at, agent, challenge) VALUES (?1, ?2, ?3, ?4)")
      .bind(id, ctx.now, agent, c).run();
  } catch {
    fail(400, "challenge already used");
  }
  return { install_id: id, secret: await installSecret(ctx.secret, id) };
}

// Verify that `sha` is the SHA-256 of <repo>@<commit>/<path>/SKILL.md, fetching it once and caching the answer.
async function verifySkillHash(ctx, repo, commit, path, sha) {
  const hit = await ctx.db.prepare("SELECT sha FROM skill_hashes WHERE skill_id = ?1 AND commit_sha = ?2 AND path = ?3")
    .bind(repo, commit, path).first();
  if (hit) return hit.sha === sha;
  const res = await ctx.fetch(skillFileUrl(repo, commit, path));
  if (!res.ok) return false;
  const real = await sha256(await res.arrayBuffer());
  await ctx.db.prepare("INSERT OR IGNORE INTO skill_hashes (skill_id, commit_sha, path, sha) VALUES (?1, ?2, ?3, ?4)")
    .bind(repo, commit, path, real).run();
  return real === sha;
}

export async function report(ctx, rawBody, signature) {
  let r;
  try { r = JSON.parse(rawBody); } catch { fail(400, "body must be JSON"); }
  const { install_id: id, skill, path = "", commit, sha, agent, source, ts } = r || {};
  if (!/^[0-9a-f]{32}$/.test(id || "")) fail(400, "install_id required");
  if (!safeEqual(signature || "", await hmac(await installSecret(ctx.secret, id), rawBody))) fail(401, "bad signature");
  if (Math.abs(ctx.now / 1000 - Number(ts)) > RULES.REPORT_SKEW_S) fail(401, "stale report");
  if (!REPO.test(skill || "") || !commitOk(skill, commit) || !/^[0-9a-f]{64}$/.test(sha || "")) fail(400, "skill, commit and sha required");
  if (typeof path !== "string" || path.length > 200 || path.includes("..") || !SKILL_PATH.test(path)) fail(400, "bad path");
  if (!AGENT.test(agent || "") || !["hook", "rule"].includes(source)) fail(400, "agent and source (hook|rule) required");

  const install = await ctx.db.prepare("SELECT id, last_day FROM installs WHERE id = ?1").bind(id).first();
  if (!install) fail(401, "unknown install");
  const day = dayOf(ctx.now);
  if (!(await bump(ctx.db, `inst:${id}:${day}`, day, RULES.REPORTS_PER_INSTALL))) fail(429, "daily report cap reached");
  const skillId = skill.toLowerCase();
  if (ctx.catalog && !(await ctx.catalog()).has(skillId)) fail(404, "skill is not in the Skills Market catalog");
  if (!(await verifySkillHash(ctx, skillId, commit, path, sha))) fail(422, "SKILL.md hash does not match the repo at that commit");

  const row = await ctx.db.prepare(
    `INSERT INTO uses (install_id, skill_id, day, count, source, agent, asn) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6)
     ON CONFLICT(install_id, skill_id, day) DO UPDATE SET count = count + 1,
       source = CASE WHEN excluded.source = 'hook' THEN 'hook' ELSE uses.source END
     RETURNING count`,
  ).bind(id, skillId, day, source, agent, ctx.asn || 0).first();
  if (install.last_day !== day) {
    await ctx.db.prepare("UPDATE installs SET days_seen = days_seen + 1, last_day = ?2 WHERE id = ?1").bind(id, day).run();
  }
  return { ok: true, counted_today: row.count === 1, day };
}

// Aggregate public numbers. A skill's votes = sum over counted installs of (1 for hook, RULE_WEIGHT for rule),
// with no ASN supplying more than MAX_ASN_SHARE of the total.
export async function aggregate(ctx) {
  const since = dayOf(ctx.now - RULES.WINDOW_DAYS * 864e5);
  const matureBefore = ctx.now - RULES.PROBATION_DAYS * 864e5;
  const { results } = await ctx.db.prepare(
    `SELECT u.skill_id, u.install_id, u.agent, u.asn, COUNT(*) AS days, SUM(u.count) AS uses,
            MAX(CASE WHEN u.source = 'hook' THEN 1 ELSE 0 END) AS hook, i.created_at, i.days_seen
       FROM uses u JOIN installs i ON i.id = u.install_id
      WHERE u.day >= ?1 AND u.skill_id NOT IN (SELECT skill_id FROM frozen_skills)
      GROUP BY u.skill_id, u.install_id`,
  ).bind(since).all();
  const skills = {};
  const counted = new Set();
  const agents = {};
  for (const r of results) {
    const s = (skills[r.skill_id] ||= { votes: 0, uses: 0, use_days: 0, pending: 0, agents: {}, byAsn: {}, flags: [] });
    s.uses += r.uses;
    s.use_days += r.days;
    const ok = r.created_at <= matureBefore && r.days_seen >= RULES.MIN_ACTIVE_DAYS;
    if (!ok) { s.pending++; continue; }
    const w = r.hook ? 1 : RULES.RULE_WEIGHT;
    s.byAsn[r.asn] = (s.byAsn[r.asn] || 0) + w;
    s.agents[r.agent] = (s.agents[r.agent] || 0) + 1;
    counted.add(r.install_id);
    agents[r.agent] = (agents[r.agent] || new Set()).add(r.install_id);
  }
  let total = 0;
  for (const s of Object.values(skills)) {
    const shares = Object.values(s.byAsn);
    const sum = shares.reduce((a, b) => a + b, 0);
    const top = Math.max(0, ...shares);
    let votes = sum;
    if (shares.length && top / sum > RULES.MAX_ASN_SHARE && sum >= 4) {
      votes = Math.max(1, 2 * (sum - top)); // the top network counts at most as much as everyone else together
      s.flags.push("one_network");
    }
    s.votes = Math.round(votes * 10) / 10;
    total += s.votes;
    delete s.byAsn;
    if (!s.flags.length) delete s.flags;
  }
  return {
    generated_at: new Date(ctx.now).toISOString(),
    rules: RULES,
    totals: {
      votes: Math.round(total * 10) / 10,
      installs: counted.size,
      agents: Object.fromEntries(Object.entries(agents).map(([a, set]) => [a, set.size])),
    },
    skills,
  };
}

export { HttpError };
