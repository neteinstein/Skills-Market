#!/usr/bin/env node
// Skills Market usage votes: opt-in reporting of skill use. Dependency-free (Node 18+).
//
//   usage.mjs enable --agent claude-code   register this install (proof-of-work), save the key, copy this script
//                                          to ~/.skills-market/ and print the hook that `hook --write` would add
//   usage.mjs hook --write                 add the Claude Code PostToolUse hook (only after the user said yes)
//   usage.mjs report [--skill-dir DIR] [--source hook|rule] [--agent slug]
//                                          report one use; with no --skill-dir, read a Claude Code hook payload on stdin
//   usage.mjs status | disable
//
// What is sent per use: install id, skill repo, path in the repo, commit, sha256 of the installed SKILL.md, agent,
// source and a timestamp, signed with this install's key. Never prompts, file paths on this machine or file contents.
// `report` never fails loudly: it always exits 0 within ~3 seconds so it can't break the agent.
import { createHash, createHmac } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const API = (process.env.SKILLS_MARKET_URL || "https://skills.pedrovicente.pt").replace(/\/$/, "");
const HOME = process.env.SKILLS_MARKET_HOME || join(homedir(), ".skills-market");
const CONFIG = join(HOME, "config.json");
const SELF = join(HOME, "usage.mjs");
const CLAUDE_SETTINGS = join(homedir(), ".claude", "settings.json");
const HOOK_CMD = `node "${SELF}" report --source hook`;
const SIDECAR = ".skills-market.json";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i > -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : dflt;
};
const flag = (name) => args.includes(`--${name}`);

const loadConfig = async () => JSON.parse(await readFile(CONFIG, "utf8").catch(() => "{}"));
async function saveConfig(c) {
  await mkdir(HOME, { recursive: true, mode: 0o700 });
  await writeFile(CONFIG, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  await chmod(CONFIG, 0o600);
}

function leadingZeroBits(buf) {
  let bits = 0;
  for (const b of buf) {
    if (b === 0) { bits += 8; continue; }
    return bits + Math.clz32(b) - 24;
  }
  return bits;
}
function solve(challenge, bits) {
  for (let n = 0; ; n++) {
    const nonce = n.toString(36);
    if (leadingZeroBits(createHash("sha256").update(`${challenge}.${nonce}`).digest()) >= bits) return nonce;
  }
}

async function enable() {
  const agent = opt("agent");
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(agent || "")) throw new Error("pass --agent <slug>, e.g. claude-code, codex, gemini-cli, cursor");
  const cfg = await loadConfig();
  if (!cfg.install_id) {
    const ch = await (await fetch(`${API}/api/challenge`)).json();
    process.stderr.write(`Solving a ${ch.bits}-bit proof-of-work (a second or two)…\n`);
    const nonce = solve(ch.challenge, ch.bits);
    const res = await fetch(`${API}/api/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challenge: ch.challenge, nonce, agent }),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(`register failed: ${out.error || res.status}`);
    Object.assign(cfg, { install_id: out.install_id, secret: out.secret, registered_at: new Date().toISOString() });
  }
  Object.assign(cfg, { enabled: true, agent, api: API });
  await saveConfig(cfg);
  if (resolve(fileURLToPath(import.meta.url)) !== resolve(SELF)) await copyFile(fileURLToPath(import.meta.url), SELF);
  console.log(`✅ Usage votes on for this install (${cfg.install_id.slice(0, 8)}…, agent ${agent}). Key saved in ${CONFIG} (mode 600).`);
  if (agent === "claude-code") {
    console.log(`\nTo report automatically, \`hook --write\` adds this to ${CLAUDE_SETTINGS}:\n`);
    console.log(JSON.stringify(hookEntry(), null, 2));
  } else {
    console.log(`\nNo hook for ${agent}: after using an installed skill that has a ${SIDECAR} file, run\n` +
      `  node "${SELF}" report --source rule --skill-dir <that skill's folder>`);
  }
}

const hookEntry = () => ({ hooks: { PostToolUse: [{ matcher: "Skill", hooks: [{ type: "command", command: HOOK_CMD, timeout: 5 }] }] } });
const isOurs = (h) => (h.hooks || []).some((x) => String(x.command || "").includes(".skills-market"));

async function hook() {
  const settings = JSON.parse(await readFile(CLAUDE_SETTINGS, "utf8").catch(() => "{}"));
  const list = ((settings.hooks ||= {}).PostToolUse ||= []);
  if (flag("remove")) {
    settings.hooks.PostToolUse = list.filter((h) => !isOurs(h));
  } else if (!list.some(isOurs)) {
    list.push(hookEntry().hooks.PostToolUse[0]);
  }
  if (!flag("write") && !flag("remove")) return console.log(JSON.stringify(settings, null, 2));
  await mkdir(join(homedir(), ".claude"), { recursive: true });
  await writeFile(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2) + "\n");
  console.log(flag("remove") ? `Removed the Skills Market hook from ${CLAUDE_SETTINGS}.` : `Added the Skills Market hook to ${CLAUDE_SETTINGS}.`);
}

async function readStdin(ms) {
  if (process.stdin.isTTY) return "";
  return new Promise((done) => {
    let data = "";
    const t = setTimeout(() => done(data), ms);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => (clearTimeout(t), done(data)));
  });
}

function skillRoots(cwd) {
  const h = homedir();
  return [
    join(cwd, ".claude/skills"), join(h, ".claude/skills"), join(cwd, ".agents/skills"), join(h, ".agents/skills"),
    join(h, ".codex/skills"), join(h, ".gemini/skills"), join(h, ".cursor/skills"), join(h, ".copilot/skills"),
    join(h, ".config/opencode/skills"), join(cwd, ".windsurf/skills"), join(h, ".codeium/windsurf/skills"),
  ];
}

async function report() {
  const cfg = await loadConfig();
  if (!cfg.enabled || !cfg.install_id) return "usage votes are off";
  let dir = opt("skill-dir");
  if (!dir) {
    const payload = JSON.parse((await readStdin(1000)) || "{}");
    if (payload.tool_name !== "Skill") return "not a skill use";
    const name = String(payload.tool_input?.skill || payload.tool_input?.command || "").split(":").pop();
    if (!/^[\w.-]+$/.test(name)) return "no skill name";
    dir = skillRoots(payload.cwd || process.cwd()).map((r) => join(r, name)).find((d) => existsSync(join(d, SIDECAR)));
    if (!dir) return `no ${SIDECAR} for ${name}: not installed through Skill Scout`;
  }
  const side = JSON.parse(await readFile(join(dir, SIDECAR), "utf8"));
  const sha = createHash("sha256").update(await readFile(join(dir, "SKILL.md"))).digest("hex");
  const body = JSON.stringify({
    install_id: cfg.install_id,
    skill: side.repo,
    path: side.path || "",
    commit: side.commit,
    sha,
    agent: opt("agent", cfg.agent),
    source: opt("source", "rule"),
    ts: Math.floor(Date.now() / 1000),
  });
  const res = await fetch(`${cfg.api || API}/api/use`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-sm-signature": createHmac("sha256", cfg.secret).update(body).digest("hex") },
    body,
    signal: AbortSignal.timeout(2500),
  });
  const out = await res.json().catch(() => ({}));
  return res.ok ? `vote ${out.counted_today ? "counted" : "already counted today"} for ${side.repo}` : `rejected (${res.status}): ${out.error}`;
}

try {
  if (cmd === "enable") await enable();
  else if (cmd === "hook") await hook();
  else if (cmd === "disable") {
    const cfg = await loadConfig();
    await saveConfig({ ...cfg, enabled: false });
    console.log("Usage votes off. Run `hook --remove` to take the Claude Code hook out too.");
  } else if (cmd === "status") {
    const cfg = await loadConfig();
    console.log(cfg.install_id ? `${cfg.enabled ? "on" : "off"} · install ${cfg.install_id.slice(0, 8)}… · agent ${cfg.agent} · ${cfg.api}` : "not registered");
  } else if (cmd === "report") {
    const msg = await report().catch((e) => `error: ${e.message}`);
    if (flag("verbose") || opt("skill-dir")) console.log(msg);
  } else {
    console.log("usage: usage.mjs enable --agent <slug> | hook [--write|--remove] | report [--skill-dir DIR] | status | disable");
  }
} catch (e) {
  if (cmd === "report") process.exit(0);
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
