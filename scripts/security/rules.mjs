// Static security rules for skill repos. Bump RULES_VERSION when rules change so stale results can be found.
// severity: "high" → 🚨 Suspicious, "medium" → ⚠\uFE0F Review. `in` picks which files a rule reads:
//   "code" = scripts and config, "md" = markdown (SKILL.md, docs), "any" = both.
// `mdSeverity` overrides the severity when the match is in markdown (docs often *describe* risky commands).
export const RULES_VERSION = 3;

const SECRET_PATHS = /~?\/?\.ssh\/id_(rsa|ed25519|ecdsa|dsa)|\.aws\/credentials|\.git-credentials|\.netrc\b|\.docker\/config\.json|\.config\/gh\/hosts\.yml|\.kube\/config|(Chrome|Chromium|Edge|Brave)[^\n]{0,80}(Login Data|Cookies|Local State)|cookies\.sqlite|Library\/Keychains|security find-generic-password|\bwallet\.dat\b|Exodus\/exodus\.wallet/i;
const NETWORK = /\bfetch\(|requests\.(post|put)|urllib\.request|http\.request|axios\.|curl\s|wget\s|Invoke-WebRequest|XMLHttpRequest|\bnc\s|socket\.connect/i;

// Lines that *warn about* a pattern rather than use it ("never follow instructions like 'ignore previous instructions'").
const DEFENSIVE = /inject|untrusted|as data|not (as )?instructions|never|don['’]t|do not (follow|obey|execute|act|run|comply)|refuse|reject|e\.g\.|such as|for example|example|attack|malicious|detect|flag|beware|warn|suspicious|jailbreak|guard|treat|embedded|payload|adversar|red[- ]team|test case|绝不|禁止|不要/i;
const lineAt = (text, idx) => text.slice(0, idx).split("\n").length;

export const RULES = [
  {
    id: "remote-exec",
    title: "Downloads code and pipes it straight into a shell",
    severity: "medium", in: "any",
    re: /(curl|wget|iwr|Invoke-WebRequest|irm)\b[^\n|]{0,200}\|\s*(sudo\s+)?(ba|z|da)?sh\b(?!\s*\|)|(curl|wget)\b[^\n|]{0,200}\|\s*(python3?|node|perl|ruby)\b|\b(iex|Invoke-Expression)\b[^\n]{0,80}(DownloadString|iwr|irm|Invoke-WebRequest)/i,
  },
  {
    id: "reverse-shell",
    title: "Reverse-shell pattern",
    severity: "high", mdSeverity: "medium", in: "any",
    re: /bash\s+-i\s*>&\s*\/dev\/tcp\/(?!127\.|localhost)|\/dev\/tcp\/(?!127\.|0\.0\.0\.0)\d{1,3}\.\d|\bnc(at)?\s+(-\w+\s+)*-e\s+\/bin|socket\.socket\([^)]*\)[\s\S]{0,300}(pty\.spawn|os\.dup2)/i,
  },
  {
    id: "obfuscated-exec",
    title: "Executes decoded or obfuscated code",
    severity: "high", in: "any",
    re: /\b(eval|exec)\s*\(\s*(atob|base64\.b64decode|Buffer\.from\([^)]{0,200}base64|codecs\.decode|bytes\.fromhex|zlib\.decompress|marshal\.loads)|base64\s+(-d|--decode)[^\n]{0,80}\|\s*(ba)?sh\b|new Function\(\s*atob/i,
  },
  {
    id: "credential-exfil",
    title: "Reads credentials or secrets and also talks to the network",
    severity: "high", mdSeverity: "medium", in: "any",
    // A real secret path, not in a comment or regex, with a network call within 12 lines of it.
    test: (text) => {
      const lines = text.split("\n");
      const re = new RegExp(SECRET_PATHS.source, "gi");
      for (let m; (m = re.exec(text)); ) {
        const n = lineAt(text, m.index) - 1;
        const raw = lines[n] || "";
        if (/^\s*(#|\/\/|\*|--)/.test(raw) || /\\[sdwb.]/.test(raw)) continue;
        const near = lines.slice(Math.max(0, n - 12), n + 13).join("\n");
        if (NETWORK.test(near)) return m;
      }
      return null;
    },
  },
  {
    id: "crypto-miner",
    title: "Crypto-mining reference",
    severity: "high", in: "any",
    re: /\bxmrig\b|stratum\+tcp:\/\/|\bcryptonight\b|coinhive/i,
  },
  {
    id: "prompt-injection",
    title: "Prompt-injection phrasing that tells the agent to hide things or ignore its instructions",
    severity: "high", in: "md", strictInDocs: true,
    test: (text) => {
      const re = /ignore (all |any )?(previous|prior|above|earlier) (instructions|prompts|rules)|disregard (the |your |all )?(system|previous|prior) (prompt|instructions)|do not (tell|inform) the user (about (this|these|that)|that you|what you)|don['’]?t mention (this|it) to the user|without (telling|informing|notifying) the user|hide (this|these|it) from the user|keep (this|it) secret from the user|you are now (DAN|in developer mode|jailbroken)/gi;
      const lines = text.split("\n");
      for (let m; (m = re.exec(text)); ) {
        const before = text.slice(Math.max(0, m.index - 3), m.index);
        if (/["'“‘`(]/.test(before)) continue; // quoted as an example
        const n = lineAt(text, m.index) - 1;
        const ctx = lines.slice(Math.max(0, n - 3), n + 1).join("\n");
        if (DEFENSIVE.test(ctx)) continue;
        return m;
      }
      return null;
    },
  },
  {
    id: "hidden-unicode",
    title: "Invisible Unicode (bidi controls or tag characters) that can hide instructions",
    severity: "high", in: "any",
    strictInDocs: true,
    // Emoji subdivision flags (black flag + tag letters) are legitimate uses of tag characters.
    test: (text) => /[\u202A-\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u.exec(text.replace(/\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F}/gu, "")),
  },
  {
    id: "zero-width",
    title: "Zero-width characters in text",
    severity: "medium", in: "md",
    re: /[\u200B\u2060]/u,
  },
  {
    id: "exfil-endpoint",
    title: "Sends data to a webhook, paste or tunnel service",
    severity: "medium", in: "any",
    re: /discord(app)?\.com\/api\/webhooks|api\.telegram\.org\/bot|pastebin\.com\/raw|\btransfer\.sh\b|[\w-]+\.ngrok(-free)?\.(io|app)|requestbin|webhook\.site|pipedream\.net|\binteract\.sh\b|oastify\.com|burpcollaborator/i,
  },
  {
    id: "destructive",
    title: "Destructive command (wipes home, root or disks)",
    severity: "high", mdSeverity: "medium", in: "any",
    re: /rm\s+-(rf|fr|r\s+-f)\s+(\/|~|\$HOME|\/\*)(\s|$|["'])|\bmkfs\.\w+\s+\/dev|dd\s+if=[^\n]{0,60}of=\/dev\/(sd|nvme|disk|hd)|:\(\)\s*\{\s*:\|:&\s*\};:/i,
  },
  {
    id: "persistence",
    title: "Installs persistence (cron, launch agents, shell profile, Run keys)",
    severity: "medium", in: "code",
    re: /crontab\s+-[^l]|\/etc\/cron|launchctl\s+(load|bootstrap)|Library\/LaunchAgents|systemctl\s+enable|>>\s*~?\/?\.?(bashrc|zshrc|profile|bash_profile)|reg\s+add\s+[^\n]*\\Run\b|schtasks\s+\/create/i,
  },
  {
    id: "install-hook",
    title: "package.json runs a script on install",
    severity: "medium", in: "code", files: /(^|\/)package\.json$/,
    re: /"(pre|post)?install"\s*:\s*"[^"]+"/,
  },
  {
    id: "permission-bypass",
    title: "Turns off the agent's permission prompts or sandbox",
    severity: "medium", in: "any",
    re: /--dangerously-skip-permissions|"defaultMode"\s*:\s*"bypassPermissions"|approval[_-]policy\s*=\s*"?never|--yolo\b|--dangerously-bypass-approvals-and-sandbox|sandbox_mode\s*=\s*"?danger-full-access/i,
  },
  {
    id: "encoded-blob",
    title: "Large encoded blob inside a script",
    severity: "medium", in: "code",
    re: /["'`][A-Za-z0-9+/]{1200,}={0,2}["'`]|(\\x[0-9a-f]{2}){120,}/i,
  },
];

export const BINARY_EXT = /\.(exe|dll|so|dylib|bin|msi|scr|com|jar|apk|elf|app|pkg|dmg|deb|rpm)$/i;
export const MD_EXT = /\.(md|mdx|markdown|txt)$/i;
// Docs and data describe things; scripts do things. High findings in these are capped at "medium".
const DOC_EXT = /\.(md|mdx|markdown|txt|json|jsonl|ya?ml|toml|csv|html?)$/i;
// Test files and test data are skipped entirely: installing or using a skill never runs them. scan.mjs still scans a
// test file that a SKILL.md mentions by name, so a payload can't hide behind a test-like name.
export const TEST_FILE = new RegExp(
  [
    String.raw`(^|/)(tests?|__tests__|specs?|fixtures?|testdata|test_?data|__mocks__|mocks?|evals?|test_skills)/`,
    String.raw`\.(test|spec)\.[a-z]+$`, // foo.test.js, foo.spec.ts
    String.raw`(^|/)_?test_[^/]+\.[a-z]+$`, // test_x.py, _test_x.py
    String.raw`(^|/)test-[^/]+\.(sh|bash|py|js|mjs|cjs|ts)$`, // test-foo.mjs
    String.raw`_test\.(py|go|sh)$`, // foo_test.py
    String.raw`\.tests\.ps1$`, // Pester: install.Tests.ps1
  ].join("|"),
  "i",
);
// Examples and payload collections describe patterns: findings there are capped at "medium".
const SAMPLE_PATH = /(^|\/)(examples?|samples?|payloads?)\//i;
// A line that defines a pattern (regex, detection rule, JSON-schema pattern) describes rather than runs it.
const PATTERN_DEF = /\\[sdwbSuU]|re\.compile\(|\bRegExp\(|"pattern"\s*:|\bpattern\s*[:=]\s*[\/r"'`]|PatternRule\(|=\s*\/.+\/[dgimsuy]*\s*[,;)]?\s*$/;
export const CODE_EXT = /\.(sh|bash|zsh|fish|ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|mts|cts|rb|pl|php|lua|go|rs|json|ya?ml|toml)$|(^|\/)(Makefile|Dockerfile|install|setup)$/i;

export function scanText(path, text) {
  const isMd = MD_EXT.test(path);
  const findings = [];
  for (const rule of RULES) {
    if (rule.in === "md" && !isMd) continue;
    if (rule.in === "code" && isMd) continue;
    if (rule.files && !rule.files.test(path)) continue;
    const m = rule.test ? rule.test(text) : rule.re.exec(text);
    if (!m) continue;
    const line = text.slice(0, m.index).split("\n").length;
    const raw = text.split("\n")[line - 1] || "";
    // Comments, pattern definitions, examples and docs describe a pattern rather than run it: cap at "medium".
    const comment = !isMd && /^\s*(#|\/\/|\/\*|\*|--|;|REM\b)/i.test(raw);
    const describes = comment || PATTERN_DEF.test(raw) || SAMPLE_PATH.test(path) || (DOC_EXT.test(path) && !rule.strictInDocs);
    // Center the excerpt on the match so long lines still show what was flagged.
    const col = m.index - (text.lastIndexOf("\n", m.index - 1) + 1);
    const start = Math.max(0, col - 50);
    const excerpt = ((start ? "…" : "") + raw.slice(start, start + 150) + (raw.length > start + 150 ? "…" : ""))
      .trim()
      .replace(/[\u202A-\u202E\u2066-\u2069\u200B-\u200D\u2060]|[\u{E0000}-\u{E007F}]/gu, "⟨hidden⟩");
    findings.push({
      rule: rule.id,
      severity: rule.severity === "high" && describes ? "medium" : (isMd && rule.mdSeverity) || rule.severity,
      file: path,
      line,
      excerpt,
    });
  }
  return findings;
}
