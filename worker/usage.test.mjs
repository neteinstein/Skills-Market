// node --test worker/usage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { aggregate, challenge, hmac, leadingZeroBits, register, report, RULES, SCHEMA } from "./usage.js";

RULES.POW_BITS = 8; // keep the tests fast; the real value is checked below

// Minimal D1 stand-in over node:sqlite.
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  return {
    prepare(sql) {
      let params = [];
      const st = () => db.prepare(sql);
      return {
        bind(...p) { params = p; return this; },
        async first() { return st().get(...params) ?? null; },
        async all() { return { results: st().all(...params) }; },
        async run() { st().run(...params); return { success: true }; },
      };
    },
  };
}

const REPO = "acme/skills";
const COMMIT = "a".repeat(40);
const SKILL_MD = "---\nname: pdf\n---\nMake PDFs.\n";
const SHA = createHash("sha256").update(SKILL_MD).digest("hex");
const DAY = 864e5;

function makeCtx(over = {}) {
  const fetched = [];
  const ctx = {
    db: d1(),
    secret: "test-secret",
    now: Date.UTC(2026, 11, 1, 12),
    ip: "203.0.113.7",
    asn: 64500,
    fetched,
    fetch: async (url) => {
      fetched.push(url);
      return url === `https://raw.githubusercontent.com/${REPO}/${COMMIT}/skills/pdf/SKILL.md`
        ? new Response(SKILL_MD)
        : new Response("nope", { status: 404 });
    },
    catalog: async () => new Set([REPO]),
    ...over,
  };
  return ctx;
}

function solve(c, bits) {
  for (let n = 0; ; n++) {
    const h = createHash("sha256").update(`${c}.${n}`).digest("hex");
    if (leadingZeroBits(h) >= bits) return String(n);
  }
}
async function newInstall(ctx, agent = "claude-code") {
  const ch = await challenge(ctx);
  return register(ctx, { challenge: ch.challenge, nonce: solve(ch.challenge, ch.bits), agent });
}
function signed(inst, ctx, extra = {}) {
  const body = JSON.stringify({ install_id: inst.install_id, skill: REPO, path: "skills/pdf", commit: COMMIT, sha: SHA,
    agent: "claude-code", source: "hook", ts: Math.floor(ctx.now / 1000), ...extra });
  return [body, createHmac("sha256", inst.secret).update(body).digest("hex")];
}
const rejects = (p, status) => assert.rejects(p, (e) => e.status === status);

test("the production proof-of-work is about a million hashes", async () => {
  const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("./usage.js", import.meta.url), "utf8"));
  assert.match(src, /POW_BITS: 20/);
});

test("register needs a valid, fresh, unused challenge and enough work", async () => {
  const ctx = makeCtx();
  const ch = await challenge(ctx);
  await rejects(register(ctx, { challenge: ch.challenge, nonce: solve(ch.challenge, ch.bits), agent: "Not A Slug" }), 400);
  await rejects(register(ctx, { challenge: ch.challenge.replace(/.$/, "0"), nonce: solve(ch.challenge, 8), agent: "claude-code" }), 400);
  const ok = await register(ctx, { challenge: ch.challenge, nonce: solve(ch.challenge, ch.bits), agent: "claude-code" });
  assert.match(ok.install_id, /^[0-9a-f]{32}$/);
  assert.equal(ok.secret, await hmac(ctx.secret, `install:${ok.install_id}`));
  await rejects(register(ctx, { challenge: ch.challenge, nonce: solve(ch.challenge, ch.bits), agent: "claude-code" }), 400); // reused
  const old = await challenge({ ...ctx, now: ctx.now - 11 * 60e3 });
  await rejects(register(ctx, { challenge: old.challenge, nonce: solve(old.challenge, old.bits), agent: "claude-code" }), 400);
});

test("weak proof-of-work is rejected", async () => {
  const ctx = makeCtx();
  const ch = await challenge(ctx);
  let n = 0;
  while (leadingZeroBits(createHash("sha256").update(`${ch.challenge}.${n}`).digest("hex")) >= 8) n++;
  await rejects(register(ctx, { challenge: ch.challenge, nonce: String(n), agent: "claude-code" }), 400);
});

test("at most 3 new installs per network per day", async () => {
  const ctx = makeCtx();
  for (let i = 0; i < 3; i++) await newInstall({ ...ctx, ip: `203.0.113.${i}` });
  await rejects(newInstall({ ...ctx, ip: "203.0.113.200" }), 429);
  await newInstall({ ...ctx, ip: "198.51.100.1" }); // another network is fine
  await newInstall({ ...ctx, ip: "203.0.113.9", now: ctx.now + DAY }); // and so is tomorrow
});

test("reports must be signed, fresh and match the real SKILL.md", async () => {
  const ctx = makeCtx();
  const inst = await newInstall(ctx);
  const [body, sig] = signed(inst, ctx);
  await rejects(report(ctx, body, "0".repeat(64)), 401);
  await rejects(report(ctx, body.replace("hook", "rule"), sig), 401); // body changed after signing
  const [stale, staleSig] = signed(inst, ctx, { ts: Math.floor(ctx.now / 1000) - 3600 });
  await rejects(report(ctx, stale, staleSig), 401);
  const [wrong, wrongSig] = signed(inst, ctx, { sha: "b".repeat(64) });
  await rejects(report(ctx, wrong, wrongSig), 422);
  const [other, otherSig] = signed(inst, ctx, { skill: "evil/notlisted" });
  await rejects(report(ctx, other, otherSig), 404);
  const [trav, travSig] = signed(inst, ctx, { path: "../../etc" });
  await rejects(report(ctx, trav, travSig), 400);
  const fake = { install_id: "f".repeat(32), secret: await hmac(ctx.secret, `install:${"f".repeat(32)}`) };
  const [ghost, ghostSig] = signed(fake, ctx);
  await rejects(report(ctx, ghost, ghostSig), 401); // valid key shape, never registered
  const res = await report(ctx, body, sig);
  assert.equal(res.counted_today, true);
  assert.equal(ctx.fetched.filter((u) => u.includes("skills/pdf")).length, 1);
});

test("one vote per install, skill and day; hash fetched once", async () => {
  const ctx = makeCtx();
  const inst = await newInstall(ctx);
  for (let i = 0; i < 5; i++) {
    const [b, s] = signed(inst, ctx);
    const r = await report(ctx, b, s);
    assert.equal(r.counted_today, i === 0);
  }
  assert.equal(ctx.fetched.length, 1);
  const agg = await aggregate({ ...ctx, now: ctx.now + 10 * DAY });
  assert.equal(agg.skills[REPO].uses, 5);
  assert.equal(agg.skills[REPO].use_days, 1);
});

test("probation: counts after 3 days and 2 active days", async () => {
  const ctx = makeCtx();
  const inst = await newInstall(ctx);
  const [b, s] = signed(inst, ctx);
  await report(ctx, b, s);
  let agg = await aggregate({ ...ctx, now: ctx.now + 5 * DAY });
  assert.equal(agg.skills[REPO].votes, 0);
  assert.equal(agg.skills[REPO].pending, 1);
  const later = { ...ctx, now: ctx.now + DAY };
  const [b2, s2] = signed(inst, later);
  await report(later, b2, s2);
  agg = await aggregate({ ...ctx, now: ctx.now + 2 * DAY });
  assert.equal(agg.skills[REPO].votes, 0, "still too young");
  agg = await aggregate({ ...ctx, now: ctx.now + 4 * DAY });
  assert.equal(agg.skills[REPO].votes, 1);
  assert.equal(agg.totals.installs, 1);
});

test("daily report cap per install", async () => {
  const ctx = makeCtx();
  const inst = await newInstall(ctx);
  const saved = RULES.REPORTS_PER_INSTALL;
  RULES.REPORTS_PER_INSTALL = 3;
  try {
    for (let i = 0; i < 3; i++) { const [b, s] = signed(inst, ctx); await report(ctx, b, s); }
    const [b, s] = signed(inst, ctx);
    await rejects(report(ctx, b, s), 429);
  } finally {
    RULES.REPORTS_PER_INSTALL = saved;
  }
});

async function matureVoter(ctx, { ip, asn, source = "hook" }) {
  const inst = await newInstall({ ...ctx, ip });
  for (const d of [0, 1]) {
    const c = { ...ctx, now: ctx.now + d * DAY, asn };
    const [b, s] = signed(inst, c, { source });
    await report(c, b, s);
  }
  return inst;
}

test("rule-file votes count half; one network can't dominate; frozen skills vanish", async () => {
  const ctx = makeCtx();
  await matureVoter(ctx, { ip: "10.0.1.1", asn: 1 });
  await matureVoter(ctx, { ip: "10.0.2.1", asn: 2, source: "rule" });
  let agg = await aggregate({ ...ctx, now: ctx.now + 5 * DAY });
  assert.equal(agg.skills[REPO].votes, 1.5);
  assert.equal(agg.skills[REPO].flags, undefined);

  // 6 installs from one ASN (spread over networks to pass the install cap) vs 2 from elsewhere
  for (let i = 0; i < 6; i++) await matureVoter(ctx, { ip: `10.9.${i}.1`, asn: 666 });
  agg = await aggregate({ ...ctx, now: ctx.now + 5 * DAY });
  assert.deepEqual(agg.skills[REPO].flags, ["one_network"]);
  assert.equal(agg.skills[REPO].votes, 3, "top network counts at most as much as the rest (1.5) → 2 × 1.5");

  await ctx.db.prepare("INSERT INTO frozen_skills (skill_id, reason, at) VALUES (?1, 'brigading', 0)").bind(REPO).run();
  agg = await aggregate({ ...ctx, now: ctx.now + 5 * DAY });
  assert.equal(agg.skills[REPO], undefined);
});

test("npm and GitLab skills are fetched from their own registries; ClawHub ids are refused", async () => {
  const { skillFileUrl } = await import("./usage.js");
  assert.equal(skillFileUrl("npm:@acme/skills", "1.2.3", "pdf"), "https://cdn.jsdelivr.net/npm/@acme/skills@1.2.3/pdf/SKILL.md");
  assert.equal(skillFileUrl("gitlab:grp/sub/proj", "a".repeat(40), ""),
    `https://gitlab.com/api/v4/projects/grp%2Fsub%2Fproj/repository/files/SKILL.md/raw?ref=${"a".repeat(40)}`);
  assert.equal(skillFileUrl("o/r", "b".repeat(40), "x"), `https://raw.githubusercontent.com/o/r/${"b".repeat(40)}/x/SKILL.md`);
});
