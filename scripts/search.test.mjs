// Tests for the per-skill index, data/search.json compaction and Skill Scout's ranking.
//   node --test scripts/search.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { parseSkillDoc, describeSkills } from "./skill-index.mjs";
import { commonPrefix, compactSkills } from "./build-search.mjs";
import { VOTE_STARS, buildCorpus, packCorpus, corpusFromPack, search, detail, toText, toJson, warningFor, parseQuery } from "../skills/skill-scout/scripts/scout.mjs";

test("parseSkillDoc reads plain, quoted and folded frontmatter", () => {
  assert.deepEqual(parseSkillDoc("---\nname: pdf\ndescription: Make PDF reports.\n---\n# x"), { name: "pdf", description: "Make PDF reports." });
  assert.equal(parseSkillDoc('---\nname: "a"\ndescription: "Say \\"hi\\""\n---').description, 'Say "hi"');
  assert.equal(parseSkillDoc("---\nname: a\ndescription: >\n  Folded line one\n  and two.\nlicense: MIT\n---").description, "Folded line one and two.");
  assert.equal(parseSkillDoc("---\nname: a\ndescription: starts here\n  and continues\n---").description, "starts here and continues");
  // No frontmatter: first heading and paragraph.
  assert.deepEqual(parseSkillDoc("# Deck maker\n\nBuilds slide decks.\n\n## Steps"), { name: "Deck maker", description: "Builds slide decks." });
});

test("describeSkills assigns files to the nearest skill folder", () => {
  const files = [
    { path: "README.md", size: 10 },
    { path: "skills/pdf/SKILL.md", size: 400 },
    { path: "skills/pdf/scripts/make.py", size: 100 },
    { path: "skills/pdf/inner/SKILL.md", size: 80 },
    { path: "skills/pdf/inner/notes.md", size: 8 },
    { path: "skills/docs/skill.md", size: 40 },
    { path: "node_modules/x/SKILL.md", size: 1 },
  ];
  const docs = new Map([["skills/pdf/SKILL.md", "---\nname: pdf\ndescription: PDFs\n---\n" + "x".repeat(300)]]);
  const { skills } = describeSkills(files, docs);
  assert.deepEqual(skills.map((k) => k.path), ["skills/docs", "skills/pdf", "skills/pdf/inner"]);
  const pdf = skills.find((k) => k.path === "skills/pdf");
  assert.equal(pdf.files, 2);
  assert.equal(pdf.scripts, true);
  assert.equal(pdf.description, "PDFs");
  assert.ok(pdf.tokens > 70);
  assert.equal(skills.find((k) => k.path === "skills/docs").file, "skill.md");
  assert.equal(skills.find((k) => k.path === "skills/pdf/inner").files, 2);
});

test("compactSkills drops copies and translations; commonPrefix never loops", () => {
  const k = (path, name, description) => ({ path, name, description });
  const out = compactSkills([k(".agents/skills/e2e", "e2e", "E2E"), k(".kiro/skills/e2e", "e2e", "E2E"), k("docs/ja-JP/skills/e2e", "e2e", "日本語"), k("skills/pdf", "pdf", "PDF")]);
  assert.deepEqual(out.map((x) => x.path), [".kiro/skills/e2e", "skills/pdf"]);
  assert.equal(commonPrefix(["a/b/c", "a/b/d"]), "a/b/");
  assert.equal(commonPrefix(["", "a"]), "");
  assert.equal(commonPrefix(["s/a", "s/a/b"]), "s/");
  assert.equal(commonPrefix(["x", "y"]), "");
});

const rows = () => [
  { id: "big/collection", n: "collection", d: "Hundreds of skills", st: 50000, au: "universal", sec: "pass", cm: "c".repeat(40), skp: "skills/",
    sk: [["pdf-report", "", "Generate PDF reports from markdown", 900, 2, 1], ["slides", "", "Make pptx slide decks", 1200, 3, 0], ["ja/pdf", "", "PDFレポートを作成する日本語スキル", 900, 1, 0]] },
  { id: "small/pptx", n: "pptx", d: "Create and edit PowerPoint pptx presentations", st: 300, au: "specific", tg: ["claude"], sec: "pass", cm: "d".repeat(40), sk: [["", "pptx", "Create and edit pptx presentations", 2000, 5, 1]] },
  { id: "risky/pptx-tool", n: "pptx-tool", d: "pptx slides helper", st: 9000, au: "universal", sec: "warn", cm: "e".repeat(40), f: [["remote-exec", "install.sh", 3, "m"]], sk: [["tool", "", "pptx slide deck helper", 500, 2, 1]] },
  { id: "evil/pptx", n: "pptx-evil", d: "pptx slides", st: 99999, au: "universal", sec: "fail", cm: "f".repeat(40), f: [["reverse-shell", "x.sh", 1, "h"]] },
  { id: "npm:deck-kit", n: "deck-kit", d: "slide deck kit", dl: 5000, o: "npm", au: "unspecified", sec: "pending" },
];

test("search ranks skills, prefers clean, hides suspicious unless asked", () => {
  const c = buildCorpus(rows());
  const res = search(c, "pptx slides", { limit: 5 });
  const ids = res.top.map((t) => t.row.id);
  assert.ok(!ids.includes("evil/pptx"), "suspicious hidden by default");
  assert.equal(res.hiddenSuspicious, 1);
  assert.ok(ids.indexOf("small/pptx") < ids.indexOf("risky/pptx-tool"), "clean before review");
  const big = res.top.find((t) => t.row.id === "big/collection");
  assert.equal(big.row.sk[big.skill][0], "skills/slides", "prefix restored and best skill picked");
  const shown = search(c, "pptx slides", { limit: 5, includeSuspicious: true });
  assert.ok(shown.top.some((t) => t.row.id === "evil/pptx"));
  assert.match(toText(shown), /🚨 Before using: SUSPICIOUS/);
});

test("each usage vote counts as a quarter star in the rating", () => {
  assert.equal(VOTE_STARS, 0.25);
  const two = [
    { id: "a/pdf", n: "pdf", d: "Make PDF reports.", st: 100, sec: "pass" },
    { id: "b/pdf", n: "pdf", d: "Make PDF reports.", st: 60, sec: "pass" },
  ];
  const score = (votes) => Object.fromEntries(search(buildCorpus(two, votes), "pdf reports").top.map((t) => [t.row.id, t.score]));
  // 160 votes = 40 stars: b/pdf ties a/pdf.
  const tie = score({ "b/pdf": { votes: 160 } });
  assert.ok(Math.abs(tie["a/pdf"] - tie["b/pdf"]) < 1e-9);
  const more = score({ "b/pdf": { votes: 200 } });
  assert.ok(more["b/pdf"] > more["a/pdf"]);
});

test("a packed index ranks exactly like a freshly built one, and is refused for other rows", () => {
  const fresh = () => structuredClone(rows());
  const built = buildCorpus(fresh());
  const pack = packCorpus(built, "stamp-1");
  const loaded = corpusFromPack(fresh(), pack, "stamp-1");
  assert.ok(loaded);
  for (const q of ["pptx slides", "pdf reports", "slides; deck", "nothing-matches-this"]) {
    const f = (c) => JSON.stringify(search(c, q, { limit: 10, includeSuspicious: true }).top.map((t) => [t.row.id, t.skill, t.score, t.more]));
    assert.equal(f(loaded), f(built), q);
  }
  assert.equal(corpusFromPack(fresh(), pack, "stamp-2"), null, "different stamp");
  assert.equal(corpusFromPack(fresh().slice(1), pack, "stamp-1"), null, "different rows");
  assert.equal(corpusFromPack(fresh(), pack.subarray(0, pack.length - 1), "stamp-1"), null, "truncated");
  assert.equal(corpusFromPack(fresh(), new Uint8Array([1, 2, 3]), "stamp-1"), null, "not a pack");
});

test("several phrasings merge, and warnings say what to tell the user", () => {
  const c = buildCorpus(rows());
  const res = search(c, "pdf report; slide deck", { limit: 5 });
  assert.deepEqual(res.queries, ["pdf report", "slide deck"]);
  const json = toJson(res);
  const big = json.find((r) => r.id === "big/collection");
  assert.ok(big && !big.warning);
  assert.equal(big.skill.url, `https://raw.githubusercontent.com/big/collection/${"c".repeat(40)}/skills/pdf-report/SKILL.md`);
  assert.match(json.find((r) => r.id === "npm:deck-kit").warning, /Not security-validated/);
  assert.match(warningFor(rows()[2], "tool"), /none in this skill's folder/);
  assert.equal(warningFor(rows()[1]), null);
});

test("translated copies rank below the original for English queries", () => {
  const c = buildCorpus(rows());
  const res = search(c, "pdf report", { limit: 1 });
  assert.equal(res.top[0].row.sk[res.top[0].skill][0], "skills/pdf-report");
});

test("synonyms count at lower weight", () => {
  const pq = parseQuery("slides");
  assert.equal(pq.terms.find((t) => t.term === "slid").weight, 1);
  assert.equal(pq.terms.find((t) => t.term === "pptx").weight, 0.4);
});

test("detail lists a repo's skills, ranks them by query, and pins one skill's files", async () => {
  const c = buildCorpus(rows());
  const all = await detail(c, "big/collection");
  assert.equal(all.skills.length, 3);
  const ranked = await detail(c, "big/collection", undefined, "slide decks");
  assert.equal(ranked.skills[0].path, "skills/slides");
  const fake = async (u) => ({ ok: true, json: async () => ({ files: [{ name: "/skills/slides/SKILL.md", size: 10 }, { name: "/skills/pdf-report/SKILL.md", size: 9 }] }), url: u });
  const one = await detail(c, "big/collection:skills/slides", fake);
  assert.deepEqual(one.skill.file_list.map((f) => f.path), ["skills/slides/SKILL.md"]);
  assert.match(one.file_url, /\/c{40}\/<path>$/);
  assert.match((await detail(c, "nope/nope")).error, /not in the catalog/);
});

test("conversational filler isn't counted as query words", () => {
  assert.deepEqual(parseQuery("is there a skill that could help me fill pdf forms").words, ["fill", "pdf", "forms"]);
  assert.deepEqual(parseQuery("please find me something for writing terraform").words, ["writing", "terraform"]);
  const res = search(buildCorpus(rows()), "is there anything that could make pptx slides", { limit: 3 });
  assert.equal(res.top[0].coverage, 1, "filler doesn't lower coverage");
});
