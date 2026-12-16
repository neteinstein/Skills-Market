#!/usr/bin/env node
// Records an AI agent's review of a repo's static-scan findings (see AGENTS.md → "Security validation").
//   node scripts/security/review.mjs owner/repo|npm:pkg|gitlab:group/project --verdict clean|suspicious|malicious --agent claude-code --note "why"
// The verdict overrides the displayed status until the repo's commit changes and it is re-scanned.
import { loadSecurity, saveSecurity } from "./scan.mjs";

const args = process.argv.slice(2);
const val = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const id = args[0];
const verdict = val("--verdict");
const agent = val("--agent");
const note = val("--note") || "";

// GitHub "owner/repo", "npm:<package>" or "gitlab:<group/project>" (the same ids as data/skills.json).
const ID = /^(?:[\w.-]+\/[\w.-]+|npm:(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*|gitlab:[\w.-]+(?:\/[\w.-]+){1,5})$/i;
if (!id || !ID.test(id)) throw new Error("usage: review.mjs owner/repo|npm:pkg|gitlab:group/project --verdict … --agent … --note …");
if (!["clean", "suspicious", "malicious"].includes(verdict)) throw new Error("--verdict must be clean, suspicious or malicious");
if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(agent || "")) throw new Error("--agent must be a lowercase slug, e.g. claude-code");
if (note.length < 20 || note.length > 400) throw new Error("--note must be 20–400 characters explaining the verdict");

const db = await loadSecurity();
const entry = db.repos[id.toLowerCase()];
if (!entry) throw new Error(`${id} has no scan yet: run scan.mjs --repo ${id} first`);
entry.ai_review = { verdict, agent, note, at: new Date().toISOString(), commit: entry.commit };
await saveSecurity(db);
console.log(`${id}: recorded ${verdict} by ${agent}`);
