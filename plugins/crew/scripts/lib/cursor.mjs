import { spawnSync } from "node:child_process";

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function runCli(bin, args, timeoutMs = 30_000, env = process.env) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", env });
  return {
    ok: !r.error && r.status === 0,
    missing: r.error?.code === "ENOENT",
    timedOut: r.error?.code === "ETIMEDOUT",
    status: r.status,
    stdout: (r.stdout || "").replace(ANSI, ""),
    stderr: (r.stderr || "").replace(ANSI, ""),
  };
}

const NOT_A_SLUG = /^(available|models?|current|default|tip|usage|loading|name|id)$/i;

/** Parse `cursor-agent models` output into model slugs (first lowercase token per line). */
export function parseModels(text) {
  const slugs = [];
  for (const raw of String(text || "").replace(ANSI, "").split("\n")) {
    const line = raw.trim().replace(/^[-*•>]\s*/, "");
    const m = line.match(/^([a-z0-9][a-z0-9._:@/[\],=-]*)/);
    if (!m) continue;
    const slug = m[1].replace(/[,:]$/, "");
    if (NOT_A_SLUG.test(slug) || !/[a-z]/.test(slug)) continue;
    if (!slugs.includes(slug)) slugs.push(slug);
  }
  return slugs;
}

/** Prefer the given effort tiers (grok-4.7-<tier>), then plain grok-4.7, then any non-fast 4.7 variant, then a fast one. */
export function pickGrok(slugs, tiers = []) {
  for (const tier of tiers) if (slugs.includes(`grok-4.7-${tier}`)) return `grok-4.7-${tier}`;
  if (slugs.includes("grok-4.7")) return "grok-4.7";
  const variants = slugs.filter((s) => /grok[-_.]?4[.-]7/i.test(s));
  return variants.find((s) => !/fast/i.test(s)) || variants[0] || null;
}

/**
 * A second reviewer from a different model family than Grok. Composer first: on current
 * Cursor plans third-party models (GPT, Gemini, Claude) are billed from prepaid credit.
 */
export function pickDeep(slugs) {
  const families = [/^composer/i, /^gpt-5/i, /gemini/i, /^claude|sonnet|opus/i];
  // match size tiers as whole slug segments ("gemini" contains "mini")
  const small = /(^|[-_.])(fast|mini|nano|lite|flash|small)([-_.\[]|$)/i;
  for (const family of families) {
    const hits = slugs.filter((s) => family.test(s) && !/grok/i.test(s));
    const plain = hits.find((s) => !small.test(s));
    if (plain || hits[0]) return plain || hits[0];
  }
  return null;
}

export function loggedIn(statusText) {
  const t = String(statusText || "");
  if (/not\s+(logged|signed)\s+in|unauthenticated|please\s+(log|sign)\s+in/i.test(t)) return false;
  return /(logged|signed)\s+in|authenticated|✓/i.test(t);
}
