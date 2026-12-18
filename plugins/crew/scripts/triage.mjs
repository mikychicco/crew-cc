#!/usr/bin/env node
/**
 * crew triage: record how Claude's verification judged a review's findings, so
 * /crew:stats can show which tier/model finds real problems (calibration).
 *
 *   node triage.mjs --run <runId> --outcomes '{"cursor:grok-4.7-xhigh-fast":{"confirmed":2,"rejected":1,"uncertain":0}}'
 *
 * Count findings AND non-met requirements (missing/partial/unclear). A finding
 * reported by two reviewers counts once for each of them.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./lib/config.mjs";
import { appendUsage } from "./lib/usage.mjs";

function fail(message) {
  process.stderr.write(`crew triage: ${message}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const get = (flag) => {
  const i = argv.indexOf(flag);
  return i === -1 ? null : argv[i + 1];
};
const runId = get("--run");
const raw = get("--outcomes");
if (!runId || !raw) fail("usage: --run <runId> --outcomes '<json>'");

let outcomes;
try {
  outcomes = JSON.parse(raw);
} catch (error) {
  fail(`--outcomes is not valid JSON: ${error.message}`);
}
if (!outcomes || typeof outcomes !== "object" || Array.isArray(outcomes)) fail("--outcomes must be an object keyed by reviewer id");

const reviewPath = join(dataDir(), "runs", runId, "review.json");
const meta = existsSync(reviewPath) ? JSON.parse(readFileSync(reviewPath, "utf8")).meta : null;
if (!meta) fail(`run not found: ${reviewPath}`);

for (const [reviewer, counts] of Object.entries(outcomes)) {
  if (!meta.reviewers.includes(reviewer)) fail(`reviewer "${reviewer}" is not part of run ${runId} (${meta.reviewers.join(", ")})`);
  const n = (k) => {
    const v = counts?.[k] ?? 0;
    if (!Number.isInteger(v) || v < 0) fail(`${reviewer}.${k} must be a non-negative integer`);
    return v;
  };
  appendUsage({ kind: "triage", runId, tier: meta.tier, mode: meta.mode, reviewer, confirmed: n("confirmed"), rejected: n("rejected"), uncertain: n("uncertain") });
}
process.stdout.write(`crew triage: logged ${Object.keys(outcomes).length} reviewer outcome(s) for ${runId}\n`);
