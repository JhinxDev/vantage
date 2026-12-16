import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import test from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const SCAN_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".css", ".html", ".json", ".yml", ".yaml", ".md", ".example"]);
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "data", "qa-screenshots"]);

function collectRepoFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRepoFiles(full));
    } else if (entry.isFile() && SCAN_EXTS.has(extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

const FORBIDDEN_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "Private LAN 192.168 IP", regex: /\b192\.168\.\d{1,3}\.\d{1,3}\b/ },
  { label: "Personal jhinx.dev hostname", regex: /\bjhinx\.dev\b/i },
  { label: "Proxmox host/CT reference", regex: /\b(?:pve-laptop|pve-optiplex|pve-mini|ct\s*113|docker-sandbox)\b/i },
  { label: "Real Discord webhook URL", regex: /https:\/\/discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/ },
  { label: "JetBrains Mono font reference", regex: /jetbrains\s*mono/i },
  { label: "UI monospace class", regex: /\bfont-mono\b/ },
];

test("open-source hygiene: zero hardcoded personal domains, LAN IPs, secrets, or forbidden UI fonts", () => {
  const files = collectRepoFiles(REPO_ROOT);
  const violations: string[] = [];

  for (const file of files) {
    const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
    if (rel === "tests/hygiene.test.ts" || rel === "tests/api.test.ts" || rel === "package-lock.json") {
      continue;
    }
    const content = readFileSync(file, "utf8");
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.regex.test(content)) {
        violations.push(`${rel}: matched ${rule.label}`);
      }
    }
  }

  assert.deepEqual(violations, []);
});
